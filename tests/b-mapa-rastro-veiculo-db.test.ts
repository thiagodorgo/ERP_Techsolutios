import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMapaDb } from "./helpers/b-mapa-db.js";

test("T-18 o caminho do carro exige módulos e respeita o perfil e a recusa individual", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async () => {
  const h = await createMapaDb();
  try {
    const car = await h.vehicle();
    const from = new Date(Date.now() - 3_600_000), to = new Date();
    const path = (id = car.id, start = from, end = to) => `/telemetry/vehicle-track?${new URLSearchParams({ vehicleId: id, from: start.toISOString(), to: end.toISOString() })}`;
    // D-DONO-0101-FROTA-TABELA-APROVADA: gestor já nasce com Rastreamento.
    assert.equal((await h.request("GET", path())).status, 200, "gestor tem Rastreamento no perfil");
    const permission = await h.db.permission.findUniqueOrThrow({ where: { key: "screen:telemetry.rastreamento" } });
    const denial = await h.db.userPermissionGrant.create({ data: {
      tenant_id: h.org.tenantId, user_id: h.org.userId, permission_id: permission.id,
      effect: "deny", starts_at: new Date("2020-01-01T00:00:00Z"),
      reason: "Recusa individual prevalece sobre o perfil",
      created_by: h.org.userId, updated_by: h.org.userId,
    } });
    try {
      const denied = await h.request("GET", path());
      assert.equal(denied.status, 403, "a recusa individual fecha o padrão do perfil");
      assert.equal(denied.json.error.reason, "permission_required");
    } finally {
      await h.db.userPermissionGrant.delete({ where: { id: denial.id } });
    }
    for (const modules of [[], ["vehicles"], ["telemetry"]]) {
      await h.db.tenant.update({ where: { id: h.org.tenantId }, data: { modules: ["field_operations", ...modules] } });
      const denied = await h.request("GET", path());
      assert.equal(denied.status, 403); // Sem a telemetria contratada, a porta geral de módulos recusa antes da regra do rastreamento.
      assert.equal(denied.json.error.reason, modules.includes("telemetry") ? "tracking_not_contracted" : "module_not_enabled");
    }
    await h.db.tenant.update({ where: { id: h.org.tenantId }, data: { modules: ["field_operations", "vehicles", "telemetry"] } });
    const empty = await h.request("GET", path());
    assert.equal(empty.status, 200); assert.deepEqual(empty.json, { data: [] }); assert.match(empty.cache ?? "", /no-store/);
    const tech = await h.user();
    const binding = await h.db.vehicleTrackingBinding.create({ data: { tenant_id: h.org.tenantId, vehicle_id: car.id, instance_key: randomUUID(), external_device_key: randomUUID() } });
    const location = await h.db.fieldOperatorLocation.create({ data: { tenant_id: h.org.tenantId, operator_user_id: tech, source: "traccar", latitude: -23, longitude: -46, recorded_at: to, metadata: {} } });
    await h.db.traccarIngressReceipt.create({ data: { tenant_id: h.org.tenantId, instance_key: binding.instance_key, message_kind: "position", external_event_key: "a".repeat(64), payload_digest: "b".repeat(64), binding_id: binding.id, vehicle_id: car.id, location_id: location.id, traccar_device_id: "1", fix_time: to } });
    const points = await h.request("GET", path());
    assert.equal(points.status, 200);
    assert.deepEqual(points.json.data, [{ capturedAt: to.toISOString(), lat: -23, lng: -46, accuracyM: null }]);
    assert.deepEqual(Object.keys(points.json.data[0]).sort(), ["accuracyM", "capturedAt", "lat", "lng"]);
    const absent = await h.request("GET", path(randomUUID()));
    assert.equal(absent.status, 404);
    const invalid = await h.request("GET", path(car.id, new Date(to.getTime() + 1), to));
    assert.equal(invalid.status, 422);
    const log = await h.db.auditLog.findFirst({ where: { tenant_id: h.org.tenantId, actor_user_id: h.org.userId, action: "vehicle_track.viewed" }, orderBy: { created_at: "desc" } });
    assert.ok(log);
    assert.doesNotMatch(JSON.stringify(log.metadata), /latitude|longitude|deviceId/);
    const options = await h.request("GET", "/telemetry/vehicle-options");
    assert.equal(options.status, 200); assert.deepEqual(Object.keys(options.json.data[0]).sort(), ["id", "model", "plate", "type"]);
  } finally { await h.close(); }
});
