import assert from "node:assert/strict";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario, entrar, portador } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
const fleet = [
  "screen:registry.vehicles", "screen:registry.providerVehicles", "screen:registry.guincheiros",
  "screen:fleet.fuel", "screen:fleet.maintenance", "screen:fleet.purchase-orders", "screen:fleet.fines",
  "screen:fleet.insurance", "screen:fleet.damages", "screen:fleet.statement", "screen:fleet.statementDetail",
  "screen:telemetry.quilometragem", "screen:telemetry.rastreamento",
];

if (!connectionString) {
  test("d01-frotapai: teste da janela exige Postgres migrado", { skip: "Executar na janela backend-postgres." });
} else {
  // Antes de carregar os módulos: sem isto o serviço cai no repositório em memória.
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  test("DB-01 padrão em organização existente, DB-02 pátio e DB-03 consulta sem escrita pela rota", async () => {
    const h = await montarSessaoReal(connectionString);
    try {
      const { tenantId } = await novaOrganizacao(h, "frota-perfis");
      await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
      const admin = await novoUsuario(h, tenantId, "administrador-frota", "tenant_admin");
      const reader = await novoUsuario(h, tenantId, "consulta-frota", "operator");
      const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial sintética", code: "FROTA" } });
      const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio sintético", address: "Endereço sintético" } });
      await h.admin.userAccessScope.createMany({ data: [
        { tenant_id: tenantId, user_id: admin.userId, scope_type: "ORGANIZATION", created_by: admin.userId, updated_by: admin.userId },
        { tenant_id: tenantId, user_id: reader.userId, scope_type: "YARD", yard_id: yard.id, created_by: admin.userId, updated_by: admin.userId },
      ] });

      // Papel próprio da fixture: representa uma organização anterior à decisão de 01/01.
      const adminRole = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "tenant_admin" } });
      await h.admin.rolePermission.deleteMany({ where: { role_id: adminRole.id, permission: { key: { in: fleet } } } });
      const readerRole = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "operator" } });
      const oldWrite = await ensurePermission(h.admin, "vehicles:create");
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: readerRole.id, permission_id: oldWrite.id } },
        create: { role_id: readerRole.id, permission_id: oldWrite.id }, update: {},
      });
      const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
      const authorize = createPersistentAuthorizationResolver(h.client);
      const owner = await authorize({ tenantId, userId: admin.userId });
      for (const key of [...fleet, "purchase_quotes:read", "purchase_quotes:create", "purchase_orders:receive"])
        assert.ok(owner.permissions.includes(key as never), key);
      const scoped = await authorize({ tenantId, userId: reader.userId });
      assert.ok(scoped.permissions.includes("vehicles:read"));
      assert.ok(!scoped.permissions.includes("vehicles:create"));
      assert.ok(!scoped.permissions.includes("screen:fleet.fuel"));

      const own = await h.admin.vehicle.create({ data: { tenant_id: tenantId, plate: "FDB1001", model: "Do pátio", base_yard_id: yard.id } });
      const withoutBase = await h.admin.vehicle.create({ data: { tenant_id: tenantId, plate: "FDB1002", model: "Sem base" } });
      const session = await entrar(h, { tenantId, email: reader.email, password: reader.password });
      const headers = portador(session.accessToken);
      const list = await fetch(`${h.baseUrl}/api/v1/vehicles`, { headers });
      assert.equal(list.status, 200);
      const body = await list.json() as { items: Array<{ id: string }> };
      assert.deepEqual(body.items.map(row => row.id).sort(), [own.id, withoutBase.id].sort());
      const before = await h.admin.vehicle.count({ where: { tenant_id: tenantId } });
      const write = await fetch(`${h.baseUrl}/api/v1/vehicles`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" });
      assert.equal(write.status, 403);
      assert.equal(await h.admin.vehicle.count({ where: { tenant_id: tenantId } }), before);
    } finally {
      await desmontarSessaoReal(h);
    }
  });
}
