import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, portador } from "./helpers/users-seg-desativado-sessao.js";

// Executar somente na janela de banco: login real, bootstrap e revogação de sessão.
const connectionString = process.env.DATABASE_URL;
type BootstrapData = {
  access: {
    yard: { enabled: boolean; reason: string | null; yards: { id: string; name: string }[] };
    channel: { mobile_app: { allowed: boolean }; tow_app: { allowed: boolean } };
  };
};
test("T-DB-1: operador autenticado recebe somente seu pátio; sessão revogada é recusada", {
  skip: connectionString ? false : "Requer PostgreSQL migrado na janela de banco.",
}, async () => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const h = await montarSessaoReal(connectionString!);
  try {
    const org = await novaOrganizacao(h, "yard-channel", { roleKey: "operator" });
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    for (const key of ["impound:read", "impound:receive"]) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: org.roleId, permission_id: permission.id } },
        create: { role_id: org.roleId, permission_id: permission.id }, update: {},
      });
    }
    const branch = await h.admin.branch.create({ data: {
      tenant_id: org.tenantId, name: "Filial de teste", code: "YARD-CHANNEL", kind: "FILIAL",
    } });
    const yard = await h.admin.yard.create({ data: {
      tenant_id: org.tenantId, branch_id: branch.id, name: "Pátio autorizado", address: "Endereço de teste",
    } });
    await h.admin.yard.create({ data: {
      tenant_id: org.tenantId, branch_id: branch.id, name: "Pátio sem concessão", address: "Endereço de teste",
    } });
    await h.admin.userAccessScope.create({ data: {
      tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id,
      created_by: org.userId, updated_by: org.userId,
    } });
    const session = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    const read = (token: string) => requestJson(h.baseUrl, "/api/v1/mobile/bootstrap", { headers: portador(token) });
    const bootstrap = await read(session.accessToken);
    assert.equal(bootstrap.status, 200);
    const data = bootstrap.body.data as BootstrapData;
    assert.deepEqual(data.access.yard, {
      enabled: true, reason: null, yards: [{ id: yard.id, name: yard.name }],
    });
    assert.equal(data.access.channel.mobile_app.allowed, true);
    assert.equal(data.access.channel.tow_app.allowed, false);

    const renewed = await requestJson(h.baseUrl, "/api/v1/auth/refresh", {
      method: "POST", body: { refresh_token: session.refreshToken },
    });
    assert.equal(renewed.status, 200);
    const renewedData = renewed.body.data as { access_token: string; refresh_token: string } & BootstrapData;
    assert.deepEqual(renewedData.access.yard, data.access.yard);
    assert.equal(renewedData.access.channel.mobile_app.allowed, true);
    const renewedBootstrap = await read(renewedData.access_token);
    assert.equal(renewedBootstrap.status, 200);
    assert.deepEqual((renewedBootstrap.body.data as BootstrapData).access.yard, data.access.yard);

    const logout = await requestJson(h.baseUrl, "/api/v1/auth/logout", {
      method: "POST", body: { refresh_token: renewedData.refresh_token },
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(logout.body.data, { revoked: true });
    assert.equal((await read(renewedData.access_token)).status, 401);
    const revokedRefresh = await requestJson(h.baseUrl, "/api/v1/auth/refresh", {
      method: "POST", body: { refresh_token: renewedData.refresh_token },
    });
    assert.equal(revokedRefresh.status, 401);

    const nextSession = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    await h.admin.user.update({ where: { id: org.userId }, data: { status: "inactive" } });
    assert.equal((await read(nextSession.accessToken)).status, 401);
  } finally {
    await desmontarSessaoReal(h);
  }
});
