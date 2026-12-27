import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryVehicleTypeRepository } from "../src/modules/vehicle-types/vehicle-types.repository.js";
import { VehicleTypeService } from "../src/modules/vehicle-types/vehicle-types.service.js";

const actor = { tenantId: "tenant-a", userId: "user-a", roles: [], permissions: [] } as const;

test("tipo ativo duplicado é recusado e nome desativado fica disponível", async () => {
  const service = new VehicleTypeService(new InMemoryVehicleTypeRepository());
  const first = await service.create(actor, { name: "Passeio", category: "CAR" });
  await assert.rejects(service.create(actor, { name: "Passeio", category: "CAR" }), (error: any) => error.statusCode === 409 && error.reason === "vehicle_type_name_exists");
  await service.update(actor, first.id, { is_active: false });
  const replacement = await service.create(actor, { name: "Passeio", category: "CAR" });
  assert.equal(replacement.isActive, true);
  await assert.rejects(service.update(actor, first.id, { is_active: true }), (error: any) => error.statusCode === 409 && error.reason === "vehicle_type_name_exists");
});
