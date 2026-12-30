import assert from "node:assert/strict";
import type { Server } from "node:http";
import test, { after, before } from "node:test";
import { randomUUID } from "node:crypto";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-convite-plataforma-mais-de-32-caracteres";
process.env.JWT_EXPIRES_IN = "15m";

let h: SessaoRealHarness;
let server: Server;
let base: string;
let tenant: string;
let other: string;
let pending: { userId: string; email: string };
let operator: { userId: string; email: string };
let ownPassword: { userId: string; email: string };
let platformHeaders: Record<string, string>;
let tenantHeaders: Record<string, string>;
let actorId: string;
const deliveredTokens: string[] = [];

const path = (org: string, user: string) => `/api/v1/platform/tenants/${org}/admin-user/${user}/invite`;
const send = (org: string, user: string, headers = platformHeaders) => requestJson(base, path(org, user), { method: "POST", headers, body: {} });
const invitationCount = () => h.admin.userInvitation.count({ where: { tenant_id: tenant } });

before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL de banco descartável migrado é obrigatório");
  h = await montarSessaoReal(process.env.DATABASE_URL!);
  const [
    { default: express },
    { attachAuthenticatedActor },
    { signAccessToken },
    { AccountSecurityService },
    { PrismaAccountSecurityRepository },
    { createPlatformRouter },
    { PrismaCoreSaasService },
    { PrismaCoreSaasStore },
    { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
  ] = await Promise.all([
    import("express"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/auth/services/account-security.service.js"),
    import("../src/modules/auth/repositories/account-security.repository.js"),
    import("../src/modules/platform/platform.routes.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
  ]);
  tenant = (await novaOrganizacao(h, "convplat-alvo")).tenantId;
  other = (await novaOrganizacao(h, "convplat-outra")).tenantId;
  const actor = await novaOrganizacao(h, "convplat-ator");
  actorId = actor.userId;
  operator = await novoUsuario(h, tenant, "operador", "operator");
  ownPassword = await novoUsuario(h, tenant, "senha-propria", "tenant_admin");
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenant, key: "tenant_admin" } });
  const created = await h.admin.user.create({ data: { tenant_id: tenant, name: "Administrador pendente", email: `pendente-${randomUUID()}@example.com`, status: "active" } });
  await h.admin.userRoleAssignment.create({ data: { tenant_id: tenant, user_id: created.id, role_id: role.id } });
  pending = { userId: created.id, email: created.email };
  const platformToken = await signAccessToken({ user_id: actor.userId, tenant_id: actor.tenantId, email: actor.email, roles: ["platform_admin"] });
  const tenantToken = await signAccessToken({ user_id: pending.userId, tenant_id: tenant, email: pending.email, roles: ["tenant_admin"] });
  platformHeaders = { authorization: `Bearer ${platformToken}` };
  tenantHeaders = { authorization: `Bearer ${tenantToken}` };

  const delivery = {
    isAvailable: () => true,
    deliverInvitation: async ({ token }: { token: string }) => { deliveredTokens.push(token); },
    deliverPasswordRecovery: async () => undefined,
  };
  const security = new AccountSecurityService(new PrismaAccountSecurityRepository(h.client), delivery, "segredo-de-teste-com-mais-de-32-caracteres");
  const client = h.client;
  const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(client, new TenantRepository(client), new UserRepository(client), new RoleRepository(client), new UserRoleRepository(client), new AuditLogRepository(client)), client);
  const app = express();
  app.use(express.json());
  app.use("/api/v1/platform", attachAuthenticatedActor(), (createPlatformRouter as any)(core, undefined, undefined, undefined, async () => security));
  server = app.listen(0, "127.0.0.1");
  base = await getBaseUrl(server);
});

after(async () => {
  if (server) await closeServer(server);
  if (h) await desmontarSessaoReal(h);
});

test("-db: reenvio pela plataforma revoga anterior na organizacao do alvo e audita sem segredos", async () => {
  const role = (await h.admin.$queryRaw<Array<{ rolbypassrls: boolean; rolsuper: boolean }>>`SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = ${h.role.roleName}`)[0]!;
  assert.deepEqual(role, { rolbypassrls: false, rolsuper: false });
  const first = await send(tenant, pending.userId);
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.deepEqual(first.body, { data: { accepted: true } });
  const before = await h.admin.userInvitation.findMany({ where: { tenant_id: tenant, user_id: pending.userId } });
  assert.equal(before.length, 1);
  const second = await send(tenant, pending.userId);
  assert.equal(second.status, 202, JSON.stringify(second.body));
  const afterRows = await h.admin.userInvitation.findMany({ where: { tenant_id: tenant, user_id: pending.userId } });
  assert.equal(afterRows.length, 2);
  assert.ok(afterRows.find((row) => row.id === before[0]!.id)?.revoked_at);
  assert.equal(afterRows.filter((row) => !row.revoked_at && !row.used_at).length, 1);
  assert.equal(deliveredTokens.length, 2);
  const audit = await h.admin.auditLog.findMany({ where: { tenant_id: tenant, actor_user_id: actorId, action: "auth.invitation.issued" } });
  assert.equal(audit.length, 2);
  const auditText = JSON.stringify(audit);
  const responseText = JSON.stringify([first.body, second.body]);
  assert.equal(auditText.includes(pending.email), false);
  for (const row of afterRows) assert.equal(auditText.includes(row.token_hash), false);
  for (const token of deliveredTokens) {
    assert.ok(token.length > 0, "o convite envia um token");
    assert.equal(auditText.includes(token), false, "a auditoria não guarda o token entregue");
    assert.equal(responseText.includes(token), false, "a resposta não devolve o token entregue");
  }
});

test("-db: organizacao errada, papel incorreto e senha propria nao gravam", async () => {
  const count = await invitationCount();
  const beforeSent = deliveredTokens.length;
  const crossed = await send(other, pending.userId);
  assert.equal(crossed.status, 404, JSON.stringify(crossed.body));
  const notAdmin = await send(tenant, operator.userId);
  assert.equal(notAdmin.status, 404, JSON.stringify(notAdmin.body));
  const alreadySet = await send(tenant, ownPassword.userId);
  assert.equal(alreadySet.status, 409, JSON.stringify(alreadySet.body));
  assert.equal(alreadySet.body.error.reason, "invitation_not_pending");
  assert.equal(await invitationCount(), count);
  assert.equal(deliveredTokens.length, beforeSent);
});

test("-db: plataforma sem permissao e organizacao comum recebem 403 sem gravar", async () => {
  const count = await invitationCount();
  const beforeSent = deliveredTokens.length;
  const restricted = await send(tenant, pending.userId, { "x-user-id": actorId, "x-role": "platform_admin", "x-permissions": "platform:tenants:read" });
  assert.equal(restricted.status, 403, JSON.stringify(restricted.body));
  const tenantActor = await send(tenant, pending.userId, tenantHeaders);
  assert.equal(tenantActor.status, 403, JSON.stringify(tenantActor.body));
  assert.equal(await invitationCount(), count);
  assert.equal(deliveredTokens.length, beforeSent);
});
