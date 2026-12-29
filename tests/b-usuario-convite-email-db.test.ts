// B-USUARIO-CONVITE-EMAIL — convite por e-mail medido no PostgreSQL, sob o papel efêmero NOSUPERUSER NOBYPASSRLS.
//   T-01-db · CA-01 — POST /api/v1/users (app real) com a entrega ligada: 201 com o convite enviado, sem a provisória,
//                     1 linha em user_invitations e 1 e-mail com /accept-invitation#t=; a senha provisória não entra.
//   T-04 · CA-04 — o admin criado pelo console da plataforma recebe o convite NA organização nova.
//   T-06 · CA-06 — POST /auth/users/:id/invite aplica o predicado único ator × usuário-alvo (404/403/202).
//   T-07 · CA-07 — usuário de outra organização → 404 sem gravar nada em organização nenhuma.
//   T-08 · CA-08 — reenvio só para quem ainda não criou a senha (409 invitation_not_pending).
// O SES é um DUBLÊ (cliente espião do SesEmailSender real): nenhuma chamada sai da máquina.
// Vermelho-controle: na main, a criação devolve a provisória e não convida; o convite para alvo de outro pátio é 202
// e o de outra organização é 409 inactive_account.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { SendEmailCommand } from "@aws-sdk/client-sesv2";

import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import {
  administradorDe,
  desmontarSessaoReal,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const url = process.env.DATABASE_URL;

if (!url) {
  test("B-USUARIO-CONVITE-EMAIL db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const ROOT_SECRET = "b-usuario-convite-email-db-root-secret-mais-de-32";
  const BASE = "https://erp.exemplo.com.br";
  const suffix = randomUUID().slice(0, 8);

  class SpySesClient {
    commands: SendEmailCommand[] = [];
    async send(command: SendEmailCommand) {
      this.commands.push(command);
      return { MessageId: `mensagem-${this.commands.length}` };
    }
  }

  let h: SessaoRealHarness;
  let ses: SpySesClient;
  let inviteServer: Server | undefined;
  let inviteBaseUrl = "";
  let resetSeam: () => void = () => undefined;

  type Actor = { readonly userId: string; readonly headers: Record<string, string> };
  let X: string;
  let Y: string;
  let yardXA: string;
  let yardXB: string;
  let actorYardA: Actor;
  let actorOrg: Actor;
  let actorY: Actor;

  const sentTo = (email: string) =>
    ses.commands.filter((command) => command.input.Destination?.ToAddresses?.[0] === email).length;
  const invitationsOf = (userId: string) => h.admin.userInvitation.count({ where: { user_id: userId } });
  const allInvitationsOf = async (userIds: readonly string[]) => h.admin.userInvitation.count({ where: { user_id: { in: [...userIds] } } });

  async function scopeRows(tenantId: string, userId: string, scopes: ReadonlyArray<{ type: "ORGANIZATION" | "YARD"; id?: string }>) {
    for (const scope of scopes) {
      await h.admin.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: userId, scope_type: scope.type, created_by: userId, updated_by: userId,
        yard_id: scope.type === "YARD" ? scope.id! : null,
      } });
    }
  }

  async function plainUser(tenantId: string, tag: string, scopes: ReadonlyArray<{ type: "ORGANIZATION" | "YARD"; id?: string }> = []) {
    const user = await h.admin.user.create({ data: {
      tenant_id: tenantId, name: `Usuário ${tag}`, email: `convite-${tag}-${suffix}@example.com`, status: "active",
    } });
    await scopeRows(tenantId, user.id, scopes);
    return { userId: user.id, email: user.email };
  }

  async function invite(actor: Actor, userId: string) {
    return requestJson(inviteBaseUrl, `/api/v1/auth/users/${userId}/invite`, { method: "POST", headers: actor.headers, body: {} });
  }

  before(async () => {
    h = await montarSessaoReal(url);
    const tenant_admin = await ensureSharedGlobalRole(h.admin, { key: "tenant_admin", name: "Global tenant_admin (convite)", scope: "system" });
    if (tenant_admin.created) h.createdGlobalRoleIds.push(tenant_admin.id);

    const [
      { default: express },
      { SesEmailSender },
      { AccountSecurityService },
      { PrismaAccountSecurityRepository },
      { EmailAccountSecurityDelivery },
      { configureCreationInvitationAccountSecurityForTests, resetCreationInvitationAccountSecurityForTests },
      { createAuthRouter },
      { PrismaCoreSaasService },
      { PrismaCoreSaasStore },
      { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
      { createPersistentAuthorizationResolver },
    ] = await Promise.all([
      import("express"),
      import("../src/infra/email/ses-email-sender.js"),
      import("../src/modules/auth/services/account-security.service.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
      import("../src/modules/auth/services/email-account-security-delivery.js"),
      import("../src/modules/auth/services/creation-invitation.js"),
      import("../src/modules/auth/routes/auth.routes.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    ]);

    ses = new SpySesClient();
    const map = new Map<string, { tokens: number; lastRefillMs: number }>();
    const delivery = new EmailAccountSecurityDelivery({
      sender: new SesEmailSender({ region: "sa-east-1", fromAddress: "nao-responda@exemplo.com.br", timeoutMs: 5000 }, ses as never),
      linkBaseUrl: BASE,
      bucketSecret: ROOT_SECRET,
      bucketStore: { get: (key: string) => map.get(key), set: (key: string, value: { tokens: number; lastRefillMs: number }) => { map.set(key, value); }, clear: () => map.clear() },
    });
    // O serviço de conta REAL, sobre o repositório Prisma REAL no papel sem bypass, com a entrega ligada (dublê do SES).
    const accountSecurity = new AccountSecurityService(new PrismaAccountSecurityRepository(h.client), delivery, ROOT_SECRET);
    configureCreationInvitationAccountSecurityForTests(async () => accountSecurity);
    resetSeam = resetCreationInvitationAccountSecurityForTests;

    const client = h.client;
    const coreSaas = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(client, new TenantRepository(client), new UserRepository(client), new RoleRepository(client), new UserRoleRepository(client), new AuditLogRepository(client)),
      client,
    );
    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", createAuthRouter({
      getAccountSecurityService: async () => accountSecurity,
      getCoreSaasService: async () => coreSaas as never,
      resolvePersistentAuthorization: createPersistentAuthorizationResolver(client),
    }));
    inviteServer = app.listen(0, "127.0.0.1");
    inviteBaseUrl = await getBaseUrl(inviteServer);

    // Organização X com dois pátios; organização Y à parte.
    X = (await novaOrganizacao(h, "convite-x")).tenantId;
    Y = (await novaOrganizacao(h, "convite-y")).tenantId;
    const branchX = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, X);
    const yardOf = async (name: string) => (await h.admin.yard.create({ data: {
      tenant_id: X, branch_id: branchX, name: `Pátio ${name} ${suffix}`, address: `Rua ${name}`, address_city: "Cidade", address_state: "SP",
    } })).id;
    yardXA = await yardOf("XA");
    yardXB = await yardOf("XB");

    actorYardA = await administradorDe(h, X);
    await scopeRows(X, actorYardA.userId, [{ type: "YARD", id: yardXA }]);
    actorOrg = await administradorDe(h, X);
    await scopeRows(X, actorOrg.userId, [{ type: "ORGANIZATION" }]);
    actorY = await administradorDe(h, Y);
    await scopeRows(Y, actorY.userId, [{ type: "ORGANIZATION" }]);
  });

  after(async () => {
    resetSeam();
    try {
      if (inviteServer) await closeServer(inviteServer);
    } finally {
      await h.admin.economicGroupManager.deleteMany({ where: { origin_tenant_id: { in: h.tenantIds } } });
      await desmontarSessaoReal(h);
    }
  });

  test("T-01-db · CA-01: criacao pela rota com entrega ligada envia convite e nao revela senha", async () => {
    const { rolbypassrls, rolsuper } = (await h.admin.$queryRaw<Array<{ rolbypassrls: boolean; rolsuper: boolean }>>`
      SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = ${h.role.roleName}`)[0]!;
    assert.deepEqual({ rolbypassrls, rolsuper }, { rolbypassrls: false, rolsuper: false });

    const email = `convite-criado-${suffix}@example.com`;
    const created = await requestJson(h.baseUrl, "/api/v1/users", {
      method: "POST",
      headers: actorOrg.headers,
      body: { cpf: "10000000108", name: "Usuário Convidado", email, roles: ["operator"], scopes: [{ scope_type: "ORGANIZATION" }] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const data = created.body.data as Record<string, unknown>;
    assert.deepEqual(data.invitation, { status: "sent" });
    assert.equal("temporaryPassword" in data, false, "a provisória não pode aparecer com a entrega ligada");
    for (const forbidden of ["token", "link", "expiresAt"]) assert.equal(forbidden in data, false, `${forbidden} no corpo`);
    assert.equal(JSON.stringify(created.body).includes("#t="), false);

    const userId = data.id as string;
    assert.equal(await h.admin.userInvitation.count({ where: { tenant_id: X, user_id: userId, used_at: null, revoked_at: null } }), 1);
    assert.equal(sentTo(email), 1);
    const text = ses.commands.find((command) => command.input.Destination?.ToAddresses?.[0] === email)?.input.Content?.Simple?.Body?.Text?.Data ?? "";
    assert.match(text, /\/accept-invitation#t=/);

    const login = await requestJson(h.baseUrl, "/api/v1/auth/login", { method: "POST", body: { tenantId: X, email, password: "QualquerSenha!123" } });
    assert.equal(login.status, 401, JSON.stringify(login.body));
  });

  test("T-04 · CA-04: admin da organizacao nova recebe convite na propria organizacao", async () => {
    await h.admin.tenant.upsert({
      where: { slug: "platform" },
      create: { slug: "platform", name: "Plataforma" },
      update: {},
    });
    const platformActor = await novaOrganizacao(h, "convite-plataforma");
    const headers = { "x-user-id": platformActor.userId, "x-role": "platform_admin" };
    const email = `convite-admin-${suffix}@example.com`;
    const created = await requestJson(h.baseUrl, "/api/v1/platform/tenants", {
      method: "POST",
      headers,
      body: { name: `Filial Convite ${suffix}`, group: { name: `Grupo Convite ${suffix}` }, admin: { name: "Admin Convite", email } },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const data = created.body.data as { organization: { id: string }; temporaryPassword?: unknown; invitation?: unknown };
    h.tenantIds.push(data.organization.id);
    assert.equal("temporaryPassword" in data, false, "a provisória não pode aparecer no console com a entrega ligada");
    assert.deepEqual(data.invitation, { status: "sent" });
    const rows = await h.admin.userInvitation.findMany({ where: { email } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.tenant_id, data.organization.id, "o convite nasce na organização NOVA");
    assert.notEqual(rows[0]!.tenant_id, platformActor.tenantId);
    assert.equal(sentTo(email), 1);

    // A segunda porta do console: o admin a mais da mesma organização.
    const email2 = `convite-admin2-${suffix}@example.com`;
    const second = await requestJson(h.baseUrl, `/api/v1/platform/tenants/${data.organization.id}/admin-user`, {
      method: "POST",
      headers,
      body: { name: "Admin Convite 2", email: email2, accessScope: "ORGANIZATION" },
    });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const secondData = second.body.data as Record<string, unknown>;
    assert.equal("temporaryPassword" in secondData, false);
    assert.deepEqual(secondData.invitation, { status: "sent" });
    const rows2 = await h.admin.userInvitation.findMany({ where: { email: email2 } });
    assert.deepEqual(rows2.map((row) => row.tenant_id), [data.organization.id]);
  });

  test("T-06 · CA-06: convite respeita o predicado ator x usuario-alvo", async () => {
    const onlyB = await plainUser(X, "so-b", [{ type: "YARD", id: yardXB }]);
    const orgWide = await plainUser(X, "org", [{ type: "ORGANIZATION" }]);
    const both = await plainUser(X, "a-e-b", [{ type: "YARD", id: yardXA }, { type: "YARD", id: yardXB }]);
    const direct = await plainUser(X, "direto-a", [{ type: "YARD", id: yardXA }]);

    const missing = await invite(actorYardA, randomUUID());
    const invisible = await invite(actorYardA, onlyB.userId);
    assert.equal(invisible.status, 404, JSON.stringify(invisible.body));
    assert.equal(invisible.body.error?.reason, "user_not_found");
    assert.deepEqual(invisible.body, missing.body, "alvo invisível responde igual ao UUID inexistente");

    for (const target of [orgWide, both]) {
      const refused = await invite(actorYardA, target.userId);
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(refused.body.error?.reason, "target_not_manageable");
    }
    const self = await invite(actorYardA, actorYardA.userId);
    assert.equal(self.status, 403, JSON.stringify(self.body));
    assert.equal(self.body.error?.reason, "target_not_manageable");

    assert.equal(await allInvitationsOf([onlyB.userId, orgWide.userId, both.userId, actorYardA.userId]), 0, "nenhuma recusa grava convite");
    for (const target of [onlyB, orgWide, both]) assert.equal(sentTo(target.email), 0, "nenhuma recusa envia e-mail");

    const allowed = await invite(actorYardA, direct.userId);
    assert.equal(allowed.status, 202, JSON.stringify(allowed.body));
    assert.equal(await invitationsOf(direct.userId), 1);

    const byOrg = await invite(actorOrg, onlyB.userId);
    assert.equal(byOrg.status, 202, JSON.stringify(byOrg.body));
    assert.equal(sentTo(onlyB.email), 1);
  });

  test("T-07 · CA-07: convite para usuario de outra organizacao e 404 sem gravar", async () => {
    const other = await plainUser(Y, "outra-org", [{ type: "ORGANIZATION" }]);
    // Só as organizações deste teste e o alvo: outros arquivos gravam convite no mesmo banco ao mesmo tempo.
    const scoped = { where: { OR: [{ user_id: other.userId }, { tenant_id: { in: [X, Y] } }] } };
    const before = await h.admin.userInvitation.count(scoped);
    const crossed = await invite(actorOrg, other.userId);
    assert.equal(crossed.status, 404, JSON.stringify(crossed.body));
    assert.equal(crossed.body.error?.reason, "user_not_found");
    assert.equal(await h.admin.userInvitation.count(scoped), before, "nenhuma linha em organização nenhuma");
    assert.equal(sentTo(other.email), 0);

    // Controle: o administrador da organização Y convida o mesmo usuário.
    const own = await invite(actorY, other.userId);
    assert.equal(own.status, 202, JSON.stringify(own.body));
  });

  test("T-08 · CA-08: reenvio so para quem nao criou senha", async () => {
    const own = await novoUsuario(h, X, "senha-propria");
    await scopeRows(X, own.userId, [{ type: "ORGANIZATION" }]);
    const provisional = await novoUsuario(h, X, "senha-provisoria");
    await h.admin.localAuthCredential.updateMany({ where: { tenant_id: X, user_id: provisional.userId }, data: { must_change_password: true } });
    const none = await plainUser(X, "sem-credencial", [{ type: "YARD", id: yardXA }]);

    const refused = await invite(actorOrg, own.userId);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error?.reason, "invitation_not_pending");
    assert.equal(await invitationsOf(own.userId), 0);
    assert.equal(sentTo(own.email), 0);

    const marked = await invite(actorOrg, provisional.userId);
    assert.equal(marked.status, 202, JSON.stringify(marked.body));
    assert.equal(await invitationsOf(provisional.userId), 1);
    assert.equal(sentTo(provisional.email), 1);

    const withoutCredential = await invite(actorOrg, none.userId);
    assert.equal(withoutCredential.status, 202, JSON.stringify(withoutCredential.body));
    assert.equal(await invitationsOf(none.userId), 1);
    assert.equal(sentTo(none.email), 1);
  });
}
