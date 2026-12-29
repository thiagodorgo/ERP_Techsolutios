// F3: reenvio pela rota e PostgreSQL com papel sem bypass; SES substituído por espião.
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
  let actorSemEscopo: Actor;
  let adminSemLinha: Actor;
  let falharConsulta = false;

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
      logger: { warn: () => undefined },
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
    const coreComFalha = new Proxy(coreSaas, {
      get(target, key) {
        if (key === "getUserForTenant" && falharConsulta) return async () => { throw new Error("falha de consulta controlada"); };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", createAuthRouter({
      getAccountSecurityService: async () => accountSecurity,
      getCoreSaasService: async () => coreComFalha as never,
      resolvePersistentAuthorization: createPersistentAuthorizationResolver(client),
    }));
    inviteServer = app.listen(0, "127.0.0.1");
    inviteBaseUrl = await getBaseUrl(inviteServer);

    // Organização X com dois pátios; organização Y à parte.
    X = (await novaOrganizacao(h, "convite-x")).tenantId;
    Y = (await novaOrganizacao(h, "convite-y")).tenantId;
    const yardOf = async (name: string) => (await h.admin.yard.create({ data: {
      tenant_id: X, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, X), name: `Pátio ${name} ${suffix}`, address: `Rua ${name}`, address_city: "Cidade", address_state: "SP",
    } })).id;
    yardXA = await yardOf("XA");
    yardXB = await yardOf("XB");

    // Administrador sem alcance gravado vale como empresa inteira (effective-reach.ts); qualquer outro perfil, não.
    adminSemLinha = await administradorDe(h, X);
    const gestor = await novoUsuario(h, X, "f3-gestor-sem-alcance", "manager");
    const papel = await h.admin.role.findFirstOrThrow({ where: { tenant_id: X, key: "manager" } });
    const permissao = await h.admin.permission.findUniqueOrThrow({ where: { key: "users.manage" } });
    await h.admin.rolePermission.create({ data: { role_id: papel.id, permission_id: permissao.id } });
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const tokenGestor = await signAccessToken({ user_id: gestor.userId, tenant_id: X, email: gestor.email, roles: [papel.key] });
    actorSemEscopo = { userId: gestor.userId, headers: { authorization: `Bearer ${tokenGestor}` } };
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
      await desmontarSessaoReal(h);
    }
  });

  test("T-14 reenvio segue o alcance de quem pede, sem excecao por papel", async () => {
    const dentro = await plainUser(X, "f3-dentro", [{ type: "YARD", id: yardXA }]);
    const outro = await plainUser(X, "f3-outro", [{ type: "YARD", id: yardXB }]);
    const misto = await plainUser(X, "f3-misto", [{ type: "YARD", id: yardXA }, { type: "YARD", id: yardXB }]);
    const semEscopo = await invite(actorSemEscopo, dentro.userId);
    assert.equal(semEscopo.status, 404, JSON.stringify(semEscopo.body));
    const fora = await invite(actorYardA, outro.userId);
    assert.equal(fora.status, 404, JSON.stringify(fora.body));
    const parcialmenteFora = await invite(actorYardA, misto.userId);
    assert.equal(parcialmenteFora.status, 403, JSON.stringify(parcialmenteFora.body));
    assert.equal(await allInvitationsOf([dentro.userId, outro.userId, misto.userId]), 0);
    for (const alvo of [dentro, outro, misto]) assert.equal(sentTo(alvo.email), 0);
    const doAdministrador = await plainUser(X, "f3-admin-sem-linha", [{ type: "YARD", id: yardXB }]);
    const administrador = await invite(adminSemLinha, doAdministrador.userId);
    assert.equal(administrador.status, 202, JSON.stringify(administrador.body));
    assert.equal(await invitationsOf(doAdministrador.userId), 1);
    const permitido = await invite(actorOrg, dentro.userId);
    assert.equal(permitido.status, 202, JSON.stringify(permitido.body));
    assert.equal(await invitationsOf(dentro.userId), 1);
    assert.equal(sentTo(dentro.email), 1);
  });

  test("T-15 reenvio sem users.manage e 403 sem gravar nem enviar", async () => {
    const operador = await novoUsuario(h, X, "f3-sem-permissao", "operator");
    await scopeRows(X, operador.userId, [{ type: "ORGANIZATION" }]);
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const token = await signAccessToken({ user_id: operador.userId, tenant_id: X, email: operador.email, roles: ["operator"] });
    const alvo = await plainUser(X, "f3-sem-permissao-alvo", [{ type: "ORGANIZATION" }]);
    const resposta = await invite({ userId: operador.userId, headers: { authorization: `Bearer ${token}` } }, alvo.userId);
    assert.equal(resposta.status, 403, JSON.stringify(resposta.body));
    assert.equal(resposta.body.error?.reason, "permission_required");
    assert.equal(await invitationsOf(alvo.userId), 0);
    assert.equal(sentTo(alvo.email), 0);
  });

  test("T-16 falha ao procurar o usuario e 503 e inexistente e 404", async () => {
    const alvo = await plainUser(X, "f3-consulta", [{ type: "ORGANIZATION" }]);
    falharConsulta = true;
    let erro;
    try { erro = await invite(actorOrg, alvo.userId); } finally { falharConsulta = false; }
    assert.equal(erro.status, 503, JSON.stringify(erro.body));
    assert.equal(erro.body.error?.reason, "account_security_unavailable");
    assert.equal(await invitationsOf(alvo.userId), 0);
    assert.equal(sentTo(alvo.email), 0);
    const ausente = await invite(actorOrg, randomUUID());
    assert.equal(ausente.status, 404, JSON.stringify(ausente.body));
    assert.equal(ausente.body.error?.reason, "user_not_found");
  });

  test("corrida: dois aceites do mesmo convite produzem uma unica senha", async () => {
    const alvo = await plainUser(X, "f3-corrida", [{ type: "ORGANIZATION" }]);
    const resposta = await invite(actorOrg, alvo.userId);
    assert.equal(resposta.status, 202, JSON.stringify(resposta.body));
    const texto = ses.commands.find((command) => command.input.Destination?.ToAddresses?.[0] === alvo.email)?.input.Content?.Simple?.Body?.Text?.Data ?? "";
    const match = /#t=([^\s]+)/.exec(texto);
    assert.ok(match, "e-mail do convite contém o link");
    const token = decodeURIComponent(match[1]!);
    const aceitar = (password: string) => requestJson(inviteBaseUrl, "/api/v1/auth/invitations/accept", { method: "POST", body: { token, password } });
    const resultados = await Promise.all([aceitar("SenhaCorrida!2026Aa"), aceitar("SenhaCorrida!2026Bb")]);
    assert.deepEqual(resultados.map((r) => r.status).sort(), [200, 400]);
    assert.equal(await h.admin.userInvitation.count({ where: { tenant_id: X, user_id: alvo.userId, used_at: { not: null } } }), 1);
  });
}
