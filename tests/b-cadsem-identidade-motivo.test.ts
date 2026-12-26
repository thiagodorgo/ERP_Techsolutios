import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryVehicleIdentityService } from "../src/modules/vehicle-identities/vehicle-identity.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] };

test("criação manual provisória aceita somente motivos declarados", async () => {
  const service = createMemoryVehicleIdentityService();
  for (const reason of [undefined, "outro", "placa ilegível"]) {
    await assert.rejects(() => service.create(actor, { unidentified: true, unidentifiedReason: reason }), (error: any) => error.statusCode === 422 && error.reason === "provisional_reason_required");
  }
  for (const reason of ["plate_illegible", "vehicle_without_plate", "mercosul_plate_legibility"]) {
    const identity = await service.create(actor, { unidentified: true, unidentifiedReason: reason });
    assert.equal(identity.unidentifiedReason, reason);
  }
});
