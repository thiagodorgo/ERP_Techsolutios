import assert from "node:assert/strict";
import type { Server } from "node:http";
import test from "node:test";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, novoUsuario } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "teste-convite-plataforma-mais-de-32-caracteres";
process.env.JWT_EXPIRES_IN = "15m";

test("-db: reenvio não armazena 404 iguais para papel errado e outra organização", async () => {
  assert.ok(process.env.DATABASE_URL);
  const h = await montarSessaoReal(process.env.DATABASE_URL);
  let server: Server | undefined;
  try {
    const [{ default: express }, { attachAuthenticatedActor }, { signAccessToken }, { createPlatformRouter },
      { PrismaCoreSaasService }, { PrismaCoreSaasStore },
      { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository }] = await Promise.all([
      import("express"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"), import("../src/modules/platform/platform.routes.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"), import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const tenant = await novaOrganizacao(h, "n7-convite-alvo");
    const other = await novaOrganizacao(h, "n7-convite-outra");
    const operator = await novoUsuario(h, tenant.tenantId, "n7-operador", "operator");
    const admin = await novoUsuario(h, tenant.tenantId, "n7-admin", "tenant_admin");
    const client = h.client;
    const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(client, new TenantRepository(client), new UserRepository(client), new RoleRepository(client), new UserRoleRepository(client), new AuditLogRepository(client)), client);
    const app = express();
    app.use(express.json());
    app.use("/api/v1/platform", attachAuthenticatedActor(), createPlatformRouter(core));
    server = app.listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);
    const token = await signAccessToken({ user_id: tenant.userId, tenant_id: tenant.tenantId, email: tenant.email, roles: ["platform_admin"] });
    const post = (org: string, user: string) => fetch(`${base}/api/v1/platform/tenants/${org}/admin-user/${user}/invite`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    const nonAdmin = await post(tenant.tenantId, operator.userId);
    const foreign = await post(other.tenantId, admin.userId);
    assert.equal(nonAdmin.status, 404);
    assert.equal(foreign.status, 404);
    assert.equal(nonAdmin.headers.get("cache-control"), "no-store");
    assert.equal(foreign.headers.get("cache-control"), "no-store");
    assert.equal(await nonAdmin.text(), await foreign.text());
  } finally {
    if (server) await closeServer(server);
    await desmontarSessaoReal(h);
  }
});
