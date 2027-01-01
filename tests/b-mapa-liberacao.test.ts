import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { VehicleLastPositionRepository } from "../src/integrations/traccar/vehicle-last-position.repository.js";
import { VehiclePositionRepository } from "../src/modules/field-location/vehicle-position.repository.js";
import { VehicleTrackRepository } from "../src/modules/telemetry/vehicle-track.repository.js";
import { VehicleStreamGate } from "../src/modules/field-ops-realtime/field-ops-realtime.routes.js";
import { vehicleTrackingReleased } from "../src/modules/field-location/vehicle-position-access.js";
import type { TraccarPositionCommand } from "../src/integrations/traccar/traccar-position.adapter.js";

const prior = process.env.ERP_VEHICLE_TRACKING_ENABLED;
delete process.env.ERP_VEHICLE_TRACKING_ENABLED;
after(() => { if (prior === undefined) delete process.env.ERP_VEHICLE_TRACKING_ENABLED; else process.env.ERP_VEHICLE_TRACKING_ENABLED = prior; });
const actor = { tenantId: "org", userId: "reader", roles: ["manager"] as const, permissions: ["field_location:read", "telemetry:read", "screen:telemetry.rastreamento"] as const };

test("COMUM-3 sem liberação externa não grava último ponto, mesmo com contrato", async () => {
  let writes = 0;
  const tx = { tenant: { findUnique: async () => ({ modules: ["vehicles", "telemetry"] }) }, tenantSubscription: { findFirst: async () => null }, $executeRaw: async () => { writes++; return 1; } } as unknown as Prisma.TransactionClient;
  const command: TraccarPositionCommand = { instanceKey: "instance", externalDeviceKey: "device", traccarDeviceId: "1", externalEventKey: "a".repeat(64), payloadDigest: "b".repeat(64), fixedAt: new Date(), receivedAt: new Date(), latitude: -23, longitude: -46, valid: true };
  await new VehicleLastPositionRepository().saveIfNewer(tx, actor.tenantId, { id: "binding", tenantId: actor.tenantId, vehicleId: "car", validFrom: new Date(0) }, command);
  assert.equal(writes, 0);
});

test("COMUM-3 leitura de posição desligada não abre transação", async () => {
  let reads = 0;
  const db = { $transaction: async () => { reads++; return { enabled: true, items: [] }; } } as unknown as PrismaClient;
  const result = await new VehiclePositionRepository(db).list(actor);
  assert.equal(reads, 0);
  assert.deepEqual(result, { enabled: false, items: [] });
});

test("COMUM-3 trajeto e seletor veicular desligados recusam antes do banco", async () => {
  let reads = 0;
  const db = { $transaction: async () => { reads++; return []; } } as unknown as PrismaClient;
  const repository = new VehicleTrackRepository(db);
  await assert.rejects(repository.options(actor), { statusCode: 403, reason: "tracking_not_contracted" });
  await assert.rejects(repository.list(actor, "car", new Date(0), new Date()), { statusCode: 403, reason: "tracking_not_contracted" });
  assert.equal(reads, 0);
});

test("COMUM-3 SSE veicular desligado não entrega mesmo com contrato; celular continua", async () => {
  const gate = new VehicleStreamGate(actor.tenantId, async () => true);
  await gate.refresh();
  assert.equal(gate.allows({ payload: { source: "traccar" } }), false);
  assert.equal(gate.allows({ payload: { source: "mobile" } }), true);
});

test("COMUM-3 só true literal libera; valor ausente ou inválido fecha", () => {
  try {
    for (const value of ["false", "TRUE", "1", "yes", ""]) {
      process.env.ERP_VEHICLE_TRACKING_ENABLED = value;
      assert.equal(vehicleTrackingReleased(), false);
    }
    process.env.ERP_VEHICLE_TRACKING_ENABLED = "true";
    assert.equal(vehicleTrackingReleased(), true);
  } finally { delete process.env.ERP_VEHICLE_TRACKING_ENABLED; }
});
