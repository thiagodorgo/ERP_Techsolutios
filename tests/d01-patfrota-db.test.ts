import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedFleetTrackingFixture, clearFleetTrackingFixture } from "./helpers/fleet-tracking-fixture.js";
import { garantirPatioDaOs, gravarAlcance } from "./helpers/work-order-yard.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, entrar, portador } from "./helpers/users-seg-desativado-sessao.js";

const databaseUrl = process.env.DATABASE_URL;

test("yard-fleet banco e HTTP: acesso, recorte, contrato, rastreador e estados", {
  skip: databaseUrl ? false : "Requer banco descartável migrado na janela oficial.", timeout: 240_000,
}, async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const h = await montarSessaoReal(databaseUrl!);
  const trackingTenants: string[] = [];
  try {
    const org = await novaOrganizacao(h, "patfrota-a", { roleKey: "operator" });
    const other = await novaOrganizacao(h, "patfrota-b", { roleKey: "operator" });
    for (const key of ["impound:read", "impound:receive"] as const) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
    }
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["patios"] } });
    const a = await garantirPatioDaOs(h.admin, org.tenantId);
    const b = await garantirPatioDaOs(h.admin, org.tenantId);
    const c = await garantirPatioDaOs(h.admin, other.tenantId);
    await gravarAlcance(h.admin, org.tenantId, org.userId, { patios: [a.yardId] });
    const createVehicle = (tenantId: string, yardId: string | null, status = "active", isActive = true) => h.admin.vehicle.create({
      data: { tenant_id: tenantId, base_yard_id: yardId, plate: randomUUID().slice(0, 8), model: "Guincho sintético", status, is_active: isActive },
    });
    const v = await createVehicle(org.tenantId, a.yardId);
    const vb = await createVehicle(org.tenantId, b.yardId);
    await createVehicle(other.tenantId, c.yardId);
    await createVehicle(org.tenantId, a.yardId, "active", false);
    const session = await entrar(h, org);
    const get = (query = "") => requestJson(h.baseUrl, `/api/v1/mobile/yard-fleet${query}`, { headers: portador(session.accessToken) });
    type Data = { positions_available: boolean; positions_reason: string; yards: { id: string }[];
      vehicles: { id: string; status: string; position: { latitude: number; stale: boolean } | null }[]; truncated: boolean };
    const data = async () => {
      const result = await get(); assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body.data as Data;
    };

    await t.test("DB-T1 pátio A não vê B, organização B nem veículo desativado; filtro proibido 404", async () => {
      assert.deepEqual((await data()).vehicles.map(row => row.id), [v.id]);
      assert.equal((await get(`?yard_id=${b.yardId}`)).status, 404);
      assert.equal((await get(`?yard_id=${c.yardId}`)).status, 404);
      assert.equal((await get("?yard_id=inválido")).status, 400);
      assert.equal((await requestJson(h.baseUrl, "/api/v1/mobile/yard-fleet")).status, 403);
    });
    await t.test("DB-T2 cada permissão, módulo e concessão são obrigatórios", async () => {
      for (const key of ["impound:read", "impound:receive"] as const) {
        const permission = await ensurePermission(h.admin, key);
        await h.admin.rolePermission.deleteMany({ where: { role_id: org.roleId, permission_id: permission.id } });
        assert.equal((await get()).status, 403);
        await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
      }
      await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [] } });
      assert.equal((await get()).status, 403);
      await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["patios"] } });
      await gravarAlcance(h.admin, org.tenantId, org.userId, "nenhum");
      assert.equal((await get()).status, 403);
      await gravarAlcance(h.admin, org.tenantId, org.userId, { patios: [a.yardId] });
    });
    await t.test("DB-T3 Frota desligada conserva lista sem coordenadas", async () => {
      const result = await data();
      assert.equal(result.positions_available, false);
      assert.equal(result.positions_reason, "module_off");
      assert.equal(result.vehicles[0].position, null);
    });
    await seedFleetTrackingFixture(h.admin, org.tenantId); trackingTenants.push(org.tenantId);
    const now = new Date();
    const binding = await h.admin.vehicleTrackingBinding.create({ data: {
      tenant_id: org.tenantId, vehicle_id: v.id, instance_key: `patfrota-${randomUUID()}`,
      external_device_key: randomUUID(), valid_from: new Date(now.getTime() - 86_400_000),
    } });
    const point = await h.admin.fieldOperatorLocation.create({ data: {
      tenant_id: org.tenantId, operator_user_id: org.userId, source: "traccar", latitude: -23, longitude: -46,
      recorded_at: new Date(now.getTime() - 16 * 60_000), metadata: {},
    } });
    await h.admin.traccarIngressReceipt.create({ data: {
      tenant_id: org.tenantId, binding_id: binding.id, vehicle_id: v.id, instance_key: binding.instance_key,
      message_kind: "position", external_event_key: randomUUID(), payload_digest: "a".repeat(64),
      traccar_device_id: "synthetic", location_id: point.id, fix_time: point.recorded_at,
    } });
    await h.admin.fieldOperatorLocation.create({ data: {
      tenant_id: org.tenantId, operator_user_id: org.userId, source: "mobile", latitude: -10, longitude: -20,
      recorded_at: now, metadata: {},
    } });
    await t.test("DB-T4 rastreador antigo fica stale; ponto novo do celular não substitui o carro", async () => {
      const result = await data();
      assert.equal(result.positions_available, true);
      assert.deepEqual(result.vehicles[0].position, { latitude: -23, longitude: -46, recorded_at: point.recorded_at.toISOString(), stale: true });
      await h.admin.vehicleTrackingBinding.update({ where: { id: binding.id }, data: { valid_to: now } });
      assert.equal((await data()).vehicles[0].position, null);
    });
    await t.test("DB-T5 contrato encerrado nega posição e conserva a lista", async () => {
      // Re-enable the binding so removing the contract check would expose a real position.
      await h.admin.vehicleTrackingBinding.update({ where: { id: binding.id }, data: { valid_to: null } });
      await h.admin.tenantSubscriptionAddon.updateMany({ where: { tenant_id: org.tenantId }, data: { valid_to: now } });
      const result = await data();
      assert.equal(result.positions_reason, "tracking_off");
      assert.equal(result.positions_available, false);
      assert.equal(result.vehicles[0].position, null);
    });
    await t.test("DB-T6 cadastro e cada estado de manutenção, OS e despacho", async () => {
      const status = async () => (await data()).vehicles.find(row => row.id === v.id)!.status;
      assert.equal(await status(), "available");
      for (const state of ["maintenance", "inactive"]) {
        await h.admin.vehicle.update({ where: { id: v.id }, data: { status: state } });
        assert.equal(await status(), "unavailable");
      }
      await h.admin.vehicle.update({ where: { id: v.id }, data: { status: "active" } });
      const maintenance = await h.admin.maintenanceOrder.create({ data: {
        tenant_id: org.tenantId, vehicle_id: v.id, type: "corretiva", description: "Teste sintético", status: "agendada",
      } });
      for (const state of ["agendada", "em_execucao", "concluida", "cancelada"]) {
        await h.admin.maintenanceOrder.update({ where: { id: maintenance.id }, data: { status: state } });
        assert.equal(await status(), ["agendada", "em_execucao"].includes(state) ? "unavailable" : "available");
      }
      for (const workshop of ["confirmed", "in_service", "done", "canceled"]) {
        await h.admin.maintenanceOrder.update({ where: { id: maintenance.id }, data: { workshop_status: workshop } });
        assert.equal(await status(), ["confirmed", "in_service"].includes(workshop) ? "unavailable" : "available");
      }
      const order = await h.admin.workOrder.create({ data: {
        tenant_id: org.tenantId, yard_id: a.yardId, vehicle_id: v.id, code: `PF-${randomUUID()}`, title: "OS sintética",
      } });
      for (const state of ["open", "assigned", "accepted", "on_route", "on_site", "in_progress", "paused", "completed", "cancelled", "rejected"]) {
        await h.admin.workOrder.update({ where: { id: order.id }, data: { status: state, ...(state === "cancelled" ? { financial_cancellation_decision: "keep" } : {}) } });
        assert.equal(await status(), ["completed", "cancelled", "rejected"].includes(state) ? "available" : "in_operation");
      }
      const dispatch = await h.admin.fieldDispatch.create({ data: {
        tenant_id: org.tenantId, work_order_id: order.id, operator_user_id: org.userId, tow_vehicle_id: v.id, status: "draft", metadata: {},
      } });
      for (const state of ["draft", "assigned", "reassigned", "accepted", "on_route", "arrived", "in_service", "completed", "cancelled", "failed"]) {
        await h.admin.fieldDispatch.update({ where: { id: dispatch.id }, data: { status: state } });
        assert.equal(await status(), ["draft", "completed", "cancelled", "failed"].includes(state) ? "available" : "in_operation");
      }
    });
    await t.test("DB-T7 empresa inteira vê A e B; filtro válido recorta", async () => {
      await gravarAlcance(h.admin, org.tenantId, org.userId, "empresa");
      assert.deepEqual(new Set((await data()).vehicles.map(row => row.id)), new Set([v.id, vb.id]));
      const result = await get(`?yard_id=${b.yardId}`);
      assert.equal(result.status, 200);
      assert.deepEqual((result.body.data as Data).vehicles.map(row => row.id), [vb.id]);
    });
  } finally {
    for (const tenantId of trackingTenants) await clearFleetTrackingFixture(h.admin, tenantId);
    await desmontarSessaoReal(h);
  }
});
