import type { PrismaClient } from "@prisma/client";

import { jwtFixtureActor } from "./auth-identity-fixture.js";
import { PASSWORD, newPassword, type Person, type TrustedBrowserHarness } from "./mfa-confiar-30-harness.js";

// Um item por linha da tabela de revogação do bloco: quem derruba o acesso, com o motivo gravado e a ação REAL do produto,
// montada sobre o cliente que o teste der (o cru, ou o que para antes de confirmar).

export type Scene = {
  readonly admin: Person;
  target: Person;
  // A mesma pessoa em outra organização; só no desvínculo.
  readonly other?: Person;
  readonly password: { current: string };
};

export type Revoker = {
  readonly name: string;
  readonly reason: "credential_changed" | "second_factor_reset" | "user_deactivated" | "organization_suspended" | "access_ended";
  // Depois dela, a pessoa ainda tem segundo fator ativo e a entrada pede o código.
  readonly asksCodeAfter: boolean;
  // Encerra TODAS as sessões da pessoa, inclusive a que a confiança acabou de abrir.
  readonly endsEverySession: boolean;
  // Uma criação que esperou por ela ainda pode terminar: é uma entrada posterior, com código certo.
  readonly laterCreationAllowed: boolean;
  // O convite só existe para quem ainda não tem senha: não há entrada com que disputar.
  readonly races: boolean;
  readonly rejectsWithoutSession?: boolean;
  scene(h: TrustedBrowserHarness): Promise<Scene>;
  prepare(
    h: TrustedBrowserHarness,
    scene: Scene,
    options: { readonly sessionsOpen: boolean },
  ): Promise<(client: PrismaClient) => Promise<unknown>>;
  restore?(h: TrustedBrowserHarness, scene: Scene): Promise<void>;
};

async function sameOrganization(h: TrustedBrowserHarness): Promise<Scene> {
  const tenantId = await h.newTenant("rev");
  return {
    admin: await h.newPerson(tenantId, { roleKey: "tenant_admin" }),
    target: await h.newPerson(tenantId),
    password: { current: PASSWORD },
  };
}

const actorOf = (person: Person, role: string) => jwtFixtureActor(person.tenantId, person.userId, [role]);

async function reactivate(h: TrustedBrowserHarness, { target }: Scene): Promise<void> {
  await h.admin.user.update({ where: { id: target.userId }, data: { status: "active" } });
}

async function accountSessions(client: PrismaClient) {
  const { AccountSessionsService } = await import("../../src/modules/account/account-sessions.js");
  return new AccountSessionsService(client);
}

async function coreOn(client: PrismaClient) {
  const [{ PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
    import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../../src/modules/core-saas/repositories/index.js"),
  ]);
  return new PrismaCoreSaasService(
    new PrismaCoreSaasStore(
      client,
      new repositories.TenantRepository(client),
      new repositories.UserRepository(client),
      new repositories.RoleRepository(client),
      new repositories.UserRoleRepository(client),
      new repositories.AuditLogRepository(client),
    ),
    client,
  );
}

export async function emailChangeOn(
  client: PrismaClient,
  tokens: string[],
  secret: string,
  authorize?: ConstructorParameters<typeof import("../../src/modules/auth/repositories/email-change.repository.js")["PrismaEmailChangeRepository"]>[1],
) {
  const [{ EmailChangeService }, { PrismaEmailChangeRepository }] = await Promise.all([
    import("../../src/modules/auth/services/email-change.service.js"),
    import("../../src/modules/auth/repositories/email-change.repository.js"),
  ]);
  return new EmailChangeService(
    new PrismaEmailChangeRepository(client, authorize),
    { sendConfirmation: async ({ token }) => (tokens.push(token), true) },
    secret,
  );
}

// A permissão de quem pede é medida em n5trocaemaild-hierarquia-db; aqui importam as travas e a revogação.
export async function allowEmailRequester(): Promise<void> {
  const { requesterAuthoritySource } = await import("../../src/modules/auth/repositories/revalidated-requester.js");
  requesterAuthoritySource.assertMayAdministerUsers = async () => undefined;
}

// Quem chama a baixa do grupo prende antes a organização de destino, como nos caminhos do produto.
async function underOrganizationLock(
  client: PrismaClient,
  target: Person,
  work: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<unknown>,
): Promise<void> {
  const { withTenantRls } = await import("../../src/database/rls.js");
  await withTenantRls(client, target.tenantId, async (tx) => {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${target.tenantId}::uuid FOR NO KEY UPDATE`;
    await work(tx as never);
  });
}

export const REVOKERS: readonly Revoker[] = [
  {
    name: "trocar a própria senha",
    reason: "credential_changed", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(h, scene) {
      return async (client) => {
        const next = newPassword();
        await h.identityLinksOn(client).changeOwnPassword(actorOf(scene.target, "viewer"), {
          currentPassword: scene.password.current, newPassword: next,
        });
        scene.password.current = next;
      };
    },
  },
  {
    name: "recuperar a senha por link",
    reason: "credential_changed", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(h, scene) {
      await h.security.requestPasswordRecovery(scene.target.tenantId, scene.target.email);
      const token = h.sent.at(-1)!;
      return async (client) => {
        const next = newPassword();
        await h.securityOn(client).completePasswordRecovery(token, next);
        scene.password.current = next;
      };
    },
  },
  {
    name: "aceitar convite",
    reason: "credential_changed", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: false,
    scene: sameOrganization,
    async prepare(h, scene) {
      await h.admin.localAuthCredential.deleteMany({ where: { tenant_id: scene.target.tenantId, user_id: scene.target.userId } });
      await h.security.issueInvitation(scene.target.tenantId, scene.target.userId, scene.admin.userId);
      const token = h.sent.at(-1)!;
      return async (client) => {
        const next = newPassword();
        await h.securityOn(client).acceptInvitation(token, next);
        scene.password.current = next;
      };
    },
  },
  {
    name: "senha redefinida pelo administrador",
    reason: "credential_changed", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(h, scene) {
      return async (client) => {
        const result = await h.identityLinksOn(client).resetPasswordByAdmin(actorOf(scene.admin, "tenant_admin"), scene.target.userId);
        scene.password.current = result.temporaryPassword;
      };
    },
  },
  {
    name: "confirmar a troca de e-mail",
    reason: "credential_changed", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(h, scene) {
      await allowEmailRequester();
      const tokens: string[] = [];
      const email = `novo-${scene.target.email}`;
      await (await emailChangeOn(h.client, tokens, h.rootSecret)).request({
        tenantId: scene.target.tenantId, userId: scene.target.userId, actorUserId: scene.admin.userId, newEmail: email,
      });
      return async (client) => {
        const confirmed = await (await emailChangeOn(client, tokens, h.rootSecret)).confirm(tokens[0]!);
        if (!confirmed) throw new Error("a troca de e-mail não foi confirmada");
        scene.target = { ...scene.target, email };
      };
    },
  },
  {
    name: "segundo fator reiniciado pelo administrador",
    reason: "second_factor_reset", asksCodeAfter: false, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(h, scene) {
      return (client) => h.identityLinksOn(client).resetSecondFactorByAdmin(actorOf(scene.admin, "tenant_admin"), scene.target.userId);
    },
  },
  {
    name: "pessoa desativada",
    reason: "user_deactivated", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(_h, scene) {
      return async (client) =>
        (await coreOn(client)).updateUser({ tenantId: scene.target.tenantId, userId: scene.target.userId, status: "inactive" } as never);
    },
    restore: reactivate,
  },
  {
    name: "saída do grupo",
    reason: "user_deactivated", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(_h, scene) {
      const { endMembershipExitGrants } = await import("../../src/modules/core-saas/services/grant-group-guard.js");
      const { tenantId, userId } = scene.target;
      return (client) => underOrganizationLock(client, scene.target, (tx) => endMembershipExitGrants(tx as never, [{ tenantId, userId }]));
    },
    restore: reactivate,
  },
  {
    name: "fim da gestão do grupo",
    reason: "user_deactivated", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(_h, scene) {
      const { endManagerGrants } = await import("../../src/modules/subscription-billing/economic-groups/economic-group-manager-access.js");
      const { tenantId, userId } = scene.target;
      return (client) => underOrganizationLock(client, scene.target, (tx) => endManagerGrants(tx as never, [{ tenantId, userId }], null));
    },
    restore: reactivate,
  },
  {
    name: "organização suspensa",
    reason: "organization_suspended", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: false, races: true,
    scene: sameOrganization,
    async prepare(_h, scene) {
      const { PrismaPlatformOrganizationsRepository } = await import("../../src/modules/platform/platform-organizations-prisma.repository.js");
      return (client) =>
        new PrismaPlatformOrganizationsRepository(client).changeStatus(
          scene.target.tenantId, { status: "suspended", reason: "security" }, scene.admin.userId,
        );
    },
    async restore(h, scene) {
      const { PrismaPlatformOrganizationsRepository } = await import("../../src/modules/platform/platform-organizations-prisma.repository.js");
      await new PrismaPlatformOrganizationsRepository(h.client).changeStatus(
        scene.target.tenantId, { status: "active", reason: "security" }, scene.admin.userId,
      );
    },
  },
  {
    name: "a pessoa encerra um acesso",
    reason: "access_ended", asksCodeAfter: true, endsEverySession: false, laterCreationAllowed: true, races: true,
    rejectsWithoutSession: true,
    scene: sameOrganization,
    async prepare(h, scene, { sessionsOpen }) {
      const sessionId = await h.seedSession(scene.target, !sessionsOpen);
      const { tenantId, userId } = scene.target;
      return async (client) => (await accountSessions(client)).revokeOne({ tenantId, userId } as never, sessionId);
    },
  },
  {
    name: "a pessoa encerra os outros acessos",
    reason: "access_ended", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: true, races: true,
    scene: sameOrganization,
    async prepare(h, scene) {
      // A sessão de quem clica já acabou no registro: nada sobra aberto, e "todas as outras" fica medível.
      const sessionId = await h.seedSession(scene.target, true);
      const { tenantId, userId } = scene.target;
      return async (client) => (await accountSessions(client)).revokeOthers({ tenantId, userId, sessionId } as never);
    },
  },
  {
    name: "o gestor encerra um acesso",
    reason: "access_ended", asksCodeAfter: true, endsEverySession: false, laterCreationAllowed: true, races: true,
    scene: sameOrganization,
    async prepare(h, scene, { sessionsOpen }) {
      const [{ SessionAdminService }, { AuditLogRepository }, { withTenantRls }] = await Promise.all([
        import("../../src/modules/auth/services/session-admin.service.js"),
        import("../../src/modules/core-saas/repositories/index.js"),
        import("../../src/database/rls.js"),
      ]);
      const sessionId = await h.seedSession(scene.target, !sessionsOpen);
      return (client) =>
        new SessionAdminService(
          (tenantId, work) => withTenantRls(client, tenantId, work),
          (tx) => new AuditLogRepository(tx),
        ).revokeSession(actorOf(scene.admin, "tenant_admin"), sessionId);
    },
  },
  {
    name: "desvínculo pedido pela pessoa",
    reason: "access_ended", asksCodeAfter: true, endsEverySession: true, laterCreationAllowed: true, races: true,
    async scene(h) {
      const base = await sameOrganization(h);
      const other = await h.newPerson(await h.newTenant("rev-outra"), { email: base.target.email });
      await h.linkPeople(base.target, other);
      return { ...base, other };
    },
    async prepare(h, scene) {
      const link = await h.admin.authIdentityLink.findFirstOrThrow({
        where: { tenant_id: scene.target.tenantId, user_id: scene.target.userId }, select: { id: true },
      });
      return (client) => h.identityLinksOn(client).unlink(actorOf(scene.other!, "viewer"), link.id, { password: PASSWORD });
    },
  },
];
