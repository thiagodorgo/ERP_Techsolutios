import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, administradorDe } from "./helpers/users-seg-desativado-sessao.js";

const connection = process.env.DATABASE_URL;
if (!connection) {
  test("dano HTTP PostgreSQL exige DATABASE_URL", { skip: "PostgreSQL migrado necessário" });
} else {
  test("HTTP PostgreSQL: OS obrigatória na criação e dano antigo consultável", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET ||= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ||= "15m";
    const h = await montarSessaoReal(connection);
    try {
      const org = await novaOrganizacao(h, "dano-os");
      await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["vehicles"] } });
      const admin = await administradorDe(h, org.tenantId);
      const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: org.tenantId, key: "tenant_admin" } });
      for (const key of ["damages:create", "damages:read", "screen:fleet.damages"]) {
        const permission = await h.admin.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
        await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } }, update: {}, create: { role_id: role.id, permission_id: permission.id } });
      }
      const vehicle = await h.admin.vehicle.create({ data: { tenant_id: org.tenantId, plate: `T${randomUUID().slice(0, 6)}`, model: "Sintético" } });
      const os = await h.admin.workOrder.create({ data: { tenant_id: org.tenantId, code: randomUUID(), title: "OS sintética" } });
      const legacy = await h.admin.damage.create({ data: { tenant_id: org.tenantId, vehicle_id: vehicle.id, data: new Date("2026-06-01"), gravidade: "moderada", descricao: "Legado", status: "registrado", discount_status: "legacy" } });
      const payload = { vehicle_id: vehicle.id, data: "2026-06-01T00:00:00.000Z", gravidade: "moderada", descricao: "Dano novo", in_garage: true };
      const missing = await requestJson(h.baseUrl, "/api/v1/damages", { method: "POST", headers: admin.headers, body: payload });
      assert.equal(missing.status, 400, JSON.stringify(missing.body));
      assert.equal(await h.admin.damage.count({ where: { tenant_id: org.tenantId } }), 1);
      const created = await requestJson(h.baseUrl, "/api/v1/damages", { method: "POST", headers: admin.headers, body: { ...payload, work_order_id: os.id } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(await h.admin.damage.count({ where: { tenant_id: org.tenantId, work_order_id: os.id } }), 1);
      const old = await requestJson(h.baseUrl, `/api/v1/damages/${legacy.id}`, { headers: admin.headers });
      assert.equal(old.status, 200, JSON.stringify(old.body));
    } finally {
      await desmontarSessaoReal(h);
    }
  });
}
