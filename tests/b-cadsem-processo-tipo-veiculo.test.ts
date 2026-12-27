import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMemoryImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
test("entrada manual sem tipo de veículo é recusada sem gravar", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const body = { entry_mode: "simple_preentry", owner_name: "Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID() };
  await assert.rejects(() => service.create(actor, body), (error: unknown) => error instanceof ImpoundError && error.statusCode === 422 && error.reason === "vehicle_type_required");
  assert.equal((await service.list(actor, {})).total, 0);
});

test("entrada manual com tipo cadastrado é aceita", async () => {
  resetImpoundRuntimeForTests();
  const { getMemoryVehicleTypeRepositoryForTests } = await import("../src/modules/vehicle-types/vehicle-types.service.js");
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read"] };
  const type = await getMemoryVehicleTypeRepositoryForTests().create({ tenantId: actor.tenantId, name: "Automóvel", category: "CAR" });
  const service = createMemoryImpoundService();
  const process = await service.create(actor, { entry_mode: "simple_preentry", owner_name: "Teste", profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_unidentified: false, vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123", yard_id: randomUUID(), vehicle_type_id: type.id });
  assert.equal(process.vehicleTypeId, type.id);
});
