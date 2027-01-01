import assert from "node:assert/strict";
import test from "node:test";
import { vehicleTechnicianName, isWithinWorkHours } from "../src/modules/field-location/vehicle-position-name.js";
import { VehicleLastPositionRepository } from "../src/integrations/traccar/vehicle-last-position.repository.js";
import type { Prisma } from "@prisma/client";
import type { TraccarPositionCommand } from "../src/integrations/traccar/traccar-position.adapter.js";

process.env.ERP_VEHICLE_TRACKING_ENABLED = "true";

const fixed = { userId: "tech", name: "Técnico", active: true };
const hours = { days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00" };
test("T-21 o carro mostra o nome certo ou nenhum", () => {
  const now = new Date("2027-01-01T15:00:00Z");
  assert.deepEqual(vehicleTechnicianName({ kind: "single", technician: fixed }, fixed, null, now), { userId: "tech", name: "Técnico" });
  assert.equal(vehicleTechnicianName({ kind: "ambiguous" }, fixed, hours, now), null);
  assert.equal(vehicleTechnicianName({ kind: "history_ambiguous" }, fixed, hours, now), null);
  assert.deepEqual(vehicleTechnicianName({ kind: "none" }, fixed, hours, now), { userId: "tech", name: "Técnico" });
  assert.equal(vehicleTechnicianName({ kind: "none" }, fixed, hours, new Date("2027-01-02T01:00:00Z")), null);
  assert.equal(vehicleTechnicianName({ kind: "none" }, fixed, null, now), null);
  assert.equal(vehicleTechnicianName({ kind: "none" }, { ...fixed, active: false }, hours, now), null);
});

test("CA-21 expediente em São Paulo atravessa meia-noite no dia de início", () => {
  const night = { days: [5], start: "22:00", end: "06:00" };
  assert.equal(isWithinWorkHours(night, new Date("2027-01-02T02:00:00Z")), true);
  assert.equal(isWithinWorkHours(night, new Date("2027-01-02T08:59:00Z")), true);
  assert.equal(isWithinWorkHours(night, new Date("2027-01-02T09:00:00Z")), false);
  assert.equal(isWithinWorkHours(night, new Date("2027-01-03T03:30:00Z")), false);
});

test("CA-22 último ponto usa o contrato na mesma transação e não grava sem as duas", async () => {
  const repository = new VehicleLastPositionRepository();
  const command = { latitude: -23, longitude: -46, fixedAt: new Date(), receivedAt: new Date() } as TraccarPositionCommand;
  const binding = { id: "binding", tenantId: "org", vehicleId: "vehicle", validFrom: new Date() };
  for (const modules of [[], ["vehicles"], ["telemetry"], ["vehicles", "telemetry"]]) {
    const writes: unknown[][] = [];
    const tx = {
      tenant: { findUnique: async () => ({ modules }) },
      tenantSubscription: { findFirst: async () => null },
      $executeRaw: async (...args: unknown[]) => { writes.push(args); return 1; },
    } as unknown as Prisma.TransactionClient;
    await repository.saveIfNewer(tx, "org", binding, command);
    assert.equal(writes.length, modules.length === 2 ? 1 : 0);
    if (writes.length) {
      const sql = (writes[0]![0] as TemplateStringsArray).join("?");
      assert.match(sql, /WHERE EXCLUDED\.fix_time > vehicle_last_positions\.fix_time/);
      assert.doesNotMatch(sql, /operator_user_id|speed|ignition|odometer/);
    }
  }
});
