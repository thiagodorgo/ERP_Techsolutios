import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryVehicleIdentityService } from "../src/modules/vehicle-identities/vehicle-identity.service.js";
import { VehicleIdentityError } from "../src/modules/vehicle-identities/vehicle-identity.types.js";
import { sendRouteError } from "../src/modules/core-saas/routes/http.js";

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

test("erro de duplicata inclui a identidade existente na resposta HTTP", () => {
  let status = 0;
  let body: any;
  const response = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; return this; } };
  sendRouteError(response as any, new VehicleIdentityError(409, "VEHICLE_IDENTITY_CONFLICT", "identity_duplicate", "Já existe uma identidade para esta placa.", "00000000-0000-4000-8000-000000000099"));
  assert.equal(status, 409);
  assert.equal(body.error.existingIdentityId, "00000000-0000-4000-8000-000000000099");
});

test("criação manual recusa placa normalizada já existente e aponta a identidade", async () => {
  const service = createMemoryVehicleIdentityService();
  const existing = await service.create(actor, { plate: "ABC-1234" });
  await assert.rejects(
    () => service.create(actor, { plate: "abc1234" }),
    (error: any) => error.statusCode === 409 && error.reason === "identity_duplicate" && error.existingIdentityId === existing.id,
  );
});
