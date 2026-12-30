import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryChecklistRepository } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";
import { readCollectionInstruments } from "../src/modules/checklists/collection-instruments.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { resetMobileChecklistSyncRuntimeForTests, syncMobileChecklistActions } from "../src/modules/mobile/mobile-checklist-sync.js";

test("Coleta aceita app antigo e conserva as leituras da fila na versão corrigida", async () => {
  const repository = new InMemoryChecklistRepository();
  const reader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
  const service = new ChecklistService(repository, undefined, undefined, undefined, reader,
    new ImpoundService(new InMemoryImpoundRepository(), undefined, reader));
  const actor = {
    tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"] as const,
    permissions: ["checklist_runs:update", "checklist_runs:complete", "checklist_runs:execute_collection_exception", "checklist_runs:reopen"] as const,
    explicitPermissions: true,
  };
  const draft = await service.createTemplate(actor, {
    name: "Vistoria de coleta", type: "custom", schema: {},
    components: [{ componentKey: "nota", type: "observation", label: "Observação", required: false, config: {}, validationRules: {}, visibilityRules: {} }],
  });
  const template = await service.publishTemplate(actor, draft.id, undefined, [{ role: "collection", vehicleInspectionType: "CAR" }]);
  async function create() {
    return (await repository.createRun({
      tenantId: actor.tenantId, actorUserId: actor.userId, checklistId: template.id,
      role: "collection", collectionJustification: "Vistoria em campo indisponível.", answers: [],
    }, template)).run;
  }
  const legacy = await create();
  assert.deepEqual(readCollectionInstruments(legacy, template.components, []), { odometerKm: null, fuelLevel: null });
  const completedLegacy = await service.completeRun(actor, legacy.id, { hasDivergence: false });
  assert.equal(completedLegacy.run.status, "completed");

  const run = await create();
  const action = (component: string, value: string | number | null) => ({
    client_action_id: randomUUID(), type: "checklist.item_answer", local_created_at: new Date().toISOString(),
    payload: { run_id: run.id, component_id: component, value },
  });
  const odometer = action("collection-odometer", 58_421);
  const fuel = action("collection-fuel-level", "quarter");
  const send = (actions: readonly ReturnType<typeof action>[]) => syncMobileChecklistActions(actor, { actions }, async () => service);
  const synchronized = await send([odometer, fuel]);
  assert.equal(synchronized.accepted.length, 2, JSON.stringify(synchronized.rejected));
  assert.deepEqual(synchronized.accepted[1]?.server_state?.answers.map(({ componentId, value }) => [componentId, value]), [
    ["collection-odometer", 58_421], ["collection-fuel-level", "quarter"],
  ]);
  resetMobileChecklistSyncRuntimeForTests();
  assert.equal((await send([odometer])).already_applied.length, 1);

  const denied = await syncMobileChecklistActions(
    { ...actor, tenantId: randomUUID() },
    { actions: [action("collection-odometer", 123)] },
    async () => service,
  );
  assert.equal(denied.rejected[0]?.error?.reason, "checklist_run_not_found");
  const signed = await service.completeRun(actor, run.id, { hasDivergence: false });
  const successor = await service.reopenRun(actor, run.id, { reason: "Conferir a quilometragem." });
  const updated = await service.updateRun(actor, successor.run.run.id, {
    answers: [{ componentId: "collection-odometer", value: null, metadata: {} }],
  }, randomUUID());
  assert.deepEqual(readCollectionInstruments(updated.run, template.components, updated.answers), { odometerKm: null, fuelLevel: "quarter" });
  assert.deepEqual(readCollectionInstruments(signed.run, template.components, signed.answers), { odometerKm: 58_421, fuelLevel: "quarter" });
  assert.deepEqual(readCollectionInstruments((await repository.getRun(actor.tenantId, run.id))!.run, template.components, []),
    { odometerKm: 58_421, fuelLevel: "quarter" });
});
