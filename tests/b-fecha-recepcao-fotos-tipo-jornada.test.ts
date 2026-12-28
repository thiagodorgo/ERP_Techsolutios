import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";
import { buildYardPhotoRequirements } from "../src/modules/impound/impound.intake.js";
import { buildInspectionReviewRow } from "../src/modules/impound/impound.inspection-review.js";
import { seedInspectionPhoto } from "./helpers/impound-photo-seed.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import type { VehicleType } from "../src/modules/vehicle-types/vehicle-types.types.js";

for (const [category, name, inspectionType, excluded] of [
  ["MOTORCYCLE", "Motocicleta", "MOTORCYCLE", "ROOF"],
  ["TRUCK", "Reboque", "TRAILER", "ENGINE"],
] as const) {
  test(`recepção de ${inspectionType} publica e valida as mesmas posições`, async () => {
    resetImpoundRuntimeForTests();
    const tenantId = randomUUID();
    const actor: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:create", "impound:transition", "impound:inspect"] };
    const typeId = randomUUID();
    const now = new Date();
    const store = getMemoryVehicleTypeRepositoryForTests() as unknown as { vehicleTypes: Map<string, VehicleType> };
    store.vehicleTypes.set(typeId, { id: typeId, tenantId, name, category, isActive: true, createdAt: now, updatedAt: now });
    const service = createMemoryImpoundService();
    const process = await service.create(actor, { vehicle_type_id: typeId, profile_id: randomUUID(), origin_authority: "Autoridade", vehicle_plate: "ABC1D23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Prata", owner_name: "Proprietario", removal_document_number: "REM-1", yard_id: randomUUID() });
    const repository = getMemoryImpoundRepositoryForTests();
    const configured = ["FRONT", "REAR", excluded];
    repository.setProfileRequiredSetsForTests(tenantId, process.profileId, configured);
    await service.transition(actor, process.id, { to: "RECEPTION" });
    await service.saveInspection(actor, process.id, { inspected_at: now.toISOString(), bodywork_state: "Bom", paint_state: "Bom", tires_state: "Bom", internal_objects: "nenhum", missing_equipment: "nenhum" });
    await seedInspectionPhoto(actor, process.id, "FRONT");
    const view = await service.getInspection(actor, process.id);
    const published = buildYardPhotoRequirements(configured, inspectionType).filter((item) => item.required).map((item) => item.position);
    assert.deepEqual(view.requiredSets, published);
    assert.deepEqual(view.requiredSets, ["FRONT", "REAR"]);
    const facts = (await repository.listInspectionReviewFacts(tenantId, [process]))[0];
    assert.deepEqual(buildInspectionReviewRow(process, facts).entryPhotos.missingSets, ["REAR"]);
    await assert.rejects(() => service.completeInspection(actor, process.id), /photo_set_missing:REAR/);
    await seedInspectionPhoto(actor, process.id, "REAR");
    assert.ok((await service.completeInspection(actor, process.id)).completedAt);
  });
}
