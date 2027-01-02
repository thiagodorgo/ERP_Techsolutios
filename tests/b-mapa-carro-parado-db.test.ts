import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { createMapaDb } from "./helpers/b-mapa-db.js";
import type { TraccarPositionCommand } from "../src/integrations/traccar/traccar-position.adapter.js";

test("B-MAPA F6 — último ponto sem chamado", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async t => {
  const h = await createMapaDb();
  // A entrada roda sob o papel sem superusuário, como em produção: a descoberta recusa linha de outra organização.
  const role = await createEphemeralRole(h.db, process.env.DATABASE_URL!);
  try {
    const { createTraccarIngestionService } = await import("../src/integrations/traccar/traccar-ingestion.service.js");
    const { cleanupVehicleLastPositions } = await import("../src/modules/field-location/vehicle-last-position.jobs.js");
    const car = await h.vehicle();
    const instanceKey = `mapa-${randomUUID()}`, device = randomUUID();
    const binding = await h.db.vehicleTrackingBinding.create({ data: { tenant_id: h.org.tenantId, vehicle_id: car.id, instance_key: instanceKey, external_device_key: device, valid_from: new Date(Date.now() - 86_400_000) } });
    const ingestion = createTraccarIngestionService({ client: role.client, timeoutMs: 3_000,
      resolver: { maxTenants: 500, hintTtlMs: 600_000, negativeTtlMs: 60_000, cacheMax: 10_000 }, publish: async () => {},
      budgets: { phaseTwo: { maxWait: 5_000, timeout: 15_000 }, discovery: { maxWait: 5_000, timeout: 15_000 } } });
    const point = (at: Date, latitude = -23): TraccarPositionCommand => ({ instanceKey, externalDeviceKey: device, traccarDeviceId: "1",
      externalEventKey: randomUUID().replaceAll("-", "").padEnd(64, "0"), payloadDigest: "a".repeat(64), fixedAt: at, receivedAt: new Date(), latitude, longitude: -46, valid: true });
    const latest = new Date(Date.now() - 1_000);
    await t.test("T-20 carro sem chamado aparece no último ponto", async () => {
      const first = await ingestion.ingest(point(latest));
      assert.equal(first.kind, "quarantined");
      if (first.kind === "quarantined") assert.equal(first.reason, "no_operator_at_fix_time");
      await ingestion.ingest(point(new Date(latest.getTime() - 1_000), -24));
      for (let index = 2; index <= 500; index++) await ingestion.ingest(point(new Date(latest.getTime() - index * 1_000)));
      const rows = await h.db.$queryRaw<Array<{ latitude: number; fix_time: Date }>>`SELECT latitude,fix_time FROM vehicle_last_positions WHERE tenant_id=${h.org.tenantId}::uuid AND vehicle_id=${car.id}::uuid`;
      assert.equal(rows.length, 1); assert.equal(rows[0]?.latitude, -23); assert.equal(rows[0]?.fix_time.getTime(), latest.getTime());
      assert.equal(await h.db.traccarIngressReceipt.count({ where: { tenant_id: h.org.tenantId } }), 0);
      assert.equal(await h.db.fieldOperatorLocation.count({ where: { tenant_id: h.org.tenantId } }), 0);
      const result = await h.request("GET", "/operations/vehicle-positions");
      assert.equal(result.status, 200); assert.equal(result.json.enabled, true);
      assert.deepEqual(Object.keys(result.json.items[0]).sort(), ["latitude", "longitude", "model", "plate", "recordedAt", "technician", "type", "vehicleId"]);
      assert.equal(result.json.items[0].technician, null); assert.match(result.cache ?? "", /no-store/);
    });
    await t.test("T-21 o carro mostra o nome certo ou nenhum sem ponto novo", async () => {
      const tech = await h.user();
      const fixed = await h.request("PUT", `/operations/vehicle-assignments/${car.id}`, { operatorUserId: tech });
      assert.equal(fixed.status, 200);
      const { VehiclePositionRepository } = await import("../src/modules/field-location/vehicle-position.repository.js");
      const actor = { tenantId: h.org.tenantId, userId: h.org.userId, roles: ["manager"] as const, permissions: ["field_location:read"] as const };
      const hours = JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "18:00" });
      await h.db.tenantSetting.upsert({ where: { tenant_id_key: { tenant_id: h.org.tenantId, key: "field_operations.work_hours" } }, create: { tenant_id: h.org.tenantId, key: "field_operations.work_hours", value: hours }, update: { value: hours } });
      const daytime = new Date(); daytime.setUTCHours(15, 0, 0, 0);
      const night = new Date(daytime); night.setUTCHours(23);
      assert.equal((await new VehiclePositionRepository(h.db, () => daytime).list(actor)).items[0]?.technician?.userId, tech);
      assert.equal((await new VehiclePositionRepository(h.db, () => night).list(actor)).items[0]?.technician, null);
      const secondTech = await h.user("Outro técnico");
      const accept = async (operatorUserId: string) => {
        const workOrder = await h.workOrder();
        const response = await h.request("POST", "/operations/dispatches", { workOrderId: workOrder.id, operatorUserId, towVehicleId: car.id });
        assert.equal(response.status, 201, JSON.stringify(response.json));
        assert.equal((await h.request("PATCH", `/operations/dispatches/${response.json.data.id}/status`, { status: "accepted" }, operatorUserId, "field_technician")).status, 200);
        return response.json.data.id as string;
      };
      const firstCall = await accept(tech);
      assert.equal((await new VehiclePositionRepository(h.db, () => night).list(actor)).items[0]?.technician?.userId, tech);
      const secondCall = await accept(secondTech);
      assert.equal((await new VehiclePositionRepository(h.db, () => daytime).list(actor)).items[0]?.technician, null);
      assert.equal((await h.request("PATCH", `/operations/dispatches/${firstCall}/status`, { status: "cancelled", reason: "Fim de teste" })).status, 200);
      assert.equal((await new VehiclePositionRepository(h.db, () => night).list(actor)).items[0]?.technician?.userId, secondTech);
      assert.equal((await h.request("PATCH", `/operations/dispatches/${secondCall}/status`, { status: "cancelled", reason: "Fim de teste" })).status, 200);
      assert.equal((await new VehiclePositionRepository(h.db, () => night).list(actor)).items[0]?.technician, null);
    });
    await t.test("T-22 sem contrato nada se guarda e o velho se apaga", async () => {
      await h.db.tenant.update({ where: { id: h.org.tenantId }, data: { modules: ["vehicles", "field_operations"] } });
      const before = await h.db.$queryRaw<Array<{ latitude: number }>>`SELECT latitude FROM vehicle_last_positions WHERE tenant_id=${h.org.tenantId}::uuid`;
      await ingestion.ingest(point(new Date(), -25));
      assert.deepEqual(await h.db.$queryRaw`SELECT latitude FROM vehicle_last_positions WHERE tenant_id=${h.org.tenantId}::uuid`, before);
      assert.deepEqual((await h.request("GET", "/operations/vehicle-positions")).json, { enabled: false, items: [] });
      await cleanupVehicleLastPositions(h.db);
      assert.deepEqual(await h.db.$queryRaw`SELECT vehicle_id FROM vehicle_last_positions WHERE tenant_id=${h.org.tenantId}::uuid`, []);
      await h.db.tenant.update({ where: { id: h.org.tenantId }, data: { modules: ["vehicles", "telemetry", "field_operations"] } });
      const oldCar = await h.vehicle();
      const oldBinding = await h.db.vehicleTrackingBinding.create({ data: { tenant_id: h.org.tenantId, vehicle_id: oldCar.id, instance_key: randomUUID(), external_device_key: randomUUID(), valid_from: new Date(Date.now() - 100 * 86_400_000) } });
      await h.db.$executeRaw`INSERT INTO vehicle_last_positions (tenant_id,vehicle_id,binding_id,latitude,longitude,fix_time,received_at)
        VALUES (${h.org.tenantId}::uuid,${oldCar.id}::uuid,${oldBinding.id}::uuid,-23,-46,now()-interval '91 days',now())`;
      assert.equal((await h.request("GET", "/operations/vehicle-positions")).json.items.length, 0);
      const otherOrg = await h.db.tenant.create({ data: { name: "Outra organização contratada", slug: `mapa-${randomUUID()}`, modules: ["vehicles", "telemetry"] } });
      const otherCar = await h.db.vehicle.create({ data: { tenant_id: otherOrg.id, plate: "OTH1A11", model: "Guincho" } });
      const otherBinding = await h.db.vehicleTrackingBinding.create({ data: { tenant_id: otherOrg.id, vehicle_id: otherCar.id, instance_key: randomUUID(), external_device_key: randomUUID(), valid_from: new Date(Date.now() - 1_000) } });
      await h.db.$executeRaw`INSERT INTO vehicle_last_positions (tenant_id,vehicle_id,binding_id,latitude,longitude,fix_time,received_at)
        VALUES (${otherOrg.id}::uuid,${otherCar.id}::uuid,${otherBinding.id}::uuid,-24,-47,now(),now())`;
      await cleanupVehicleLastPositions(h.db);
      assert.deepEqual(await h.db.$queryRaw`SELECT vehicle_id FROM vehicle_last_positions WHERE tenant_id=${h.org.tenantId}::uuid`, []);
      assert.deepEqual(await h.db.$queryRaw`SELECT vehicle_id::text FROM vehicle_last_positions WHERE tenant_id=${otherOrg.id}::uuid`, [{ vehicle_id: otherCar.id }]);
      process.env.ERP_VEHICLE_TRACKING_ENABLED = "false";
      try {
        await cleanupVehicleLastPositions(h.db);
        assert.deepEqual(await h.db.$queryRaw`SELECT vehicle_id::text FROM vehicle_last_positions WHERE tenant_id=${otherOrg.id}::uuid`, [{ vehicle_id: otherCar.id }], "desligar a liberação não apaga dado válido de empresa contratada");
      } finally { process.env.ERP_VEHICLE_TRACKING_ENABLED = "true"; }
      await ingestion.ingest(point(new Date(Date.now() - 1_000)));
      await h.db.vehicleTrackingBinding.update({ where: { id: binding.id }, data: { valid_to: new Date() } });
      assert.equal((await h.request("GET", "/operations/vehicle-positions")).json.items.length, 0);
      await cleanupVehicleLastPositions(h.db);
      assert.deepEqual(await h.db.$queryRaw`SELECT vehicle_id FROM vehicle_last_positions WHERE tenant_id=${h.org.tenantId}::uuid`, []);
    });
  } finally { await role.drop(); await h.close(); }
});
