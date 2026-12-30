import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryChecklistRepository } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";
import { readCollectionInstruments } from "../src/modules/checklists/collection-instruments.js";
import { InMemoryImpoundChecklistLinkRepository } from "../src/modules/impound/impound.checklist-link.repository.js";
import { ImpoundChecklistLinkService } from "../src/modules/impound/impound.checklist-link.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { resetMobileChecklistSyncRuntimeForTests, syncMobileChecklistActions } from "../src/modules/mobile/mobile-checklist-sync.js";

test("Coleta aceita app antigo e conserva as leituras da fila na versão corrigida", async (t) => {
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

  for (const restart of [false, true]) {
    const first = action("collection-odometer", 58421);
    const level = action("collection-fuel-level", "quarter");
    const original = await send([first, level]);
    assert.equal(original.accepted.length, 2);
    assert.equal((await send([action("collection-odometer", 58422), action("collection-fuel-level", "full")])).accepted.length, 2);
    if (restart) resetMobileChecklistSyncRuntimeForTests();
    const replay = await send([first, level]);
    const current = await repository.getRun(actor.tenantId, run.id);
    assert.equal(current?.run.collectionOdometerKm, 58422);
    assert.equal(current?.run.collectionFuelLevel, "full");
    assert.deepEqual(replay.already_applied.map(r => r.server_state?.answers), original.accepted.map(r => r.server_state?.answers));
    const other = await syncMobileChecklistActions({ ...actor, userId: randomUUID() }, {
      actions: [first, level].map((entry) => ({ ...entry, local_created_at: new Date().toISOString() })),
    }, async () => service);
    assert.equal(other.accepted.length, 2);
    assert.equal((await repository.getRun(actor.tenantId, run.id))?.run.collectionOdometerKm, 58421);
  }

  await t.test("A ação já aplicada responde o recibo do ator antes do escopo; a nova e a de conteúdo trocado, não", async (s) => {
    const own = await create();
    const reading = (value: number) => ({
      ...action("collection-odometer", value),
      payload: { run_id: own.id, component_id: "collection-odometer", value },
    });
    const applied = reading(58430);
    assert.equal((await send([applied])).accepted.length, 1);
    resetMobileChecklistSyncRuntimeForTests();
    // A OS mudou de responsável: toda escrita passa a ser recusada pelo escopo.
    s.mock.method(service, "assertRunMutationScope", async () => { throw new Error("fora do escopo"); });
    const changed = { ...applied, payload: { ...applied.payload, value: 58431 } };
    const replay = await send([applied]);
    assert.deepEqual(replay.already_applied.map((item) => item.client_action_id), [applied.client_action_id]);
    for (const refused of [changed, reading(58432)]) {
      resetMobileChecklistSyncRuntimeForTests();
      const { summary } = await send([refused]);
      assert.deepEqual([summary.accepted, summary.already_applied], [0, 0]);
    }
    const stranger = await syncMobileChecklistActions({ ...actor, userId: randomUUID() }, { actions: [applied] }, async () => service);
    assert.deepEqual([stranger.summary.accepted, stranger.summary.already_applied], [0, 0], "o recibo é só do ator");
    assert.equal((await repository.getRun(actor.tenantId, own.id))?.run.collectionOdometerKm, 58430);
  });

  await t.test("Leituras sem recibo respeitam a versão e preservam o valor local no conflito", async () => {
    const historical = await create();
    const reading = (value: number, at: string, expectedVersion?: string | null) => ({
      ...action("collection-odometer", value),
      local_created_at: at,
      payload: { run_id: historical.id, component_id: "collection-odometer", value, expected_version: expectedVersion },
    });
    const sync = (entry: ReturnType<typeof reading>) => syncMobileChecklistActions(actor, { actions: [entry] }, async () => service);
    const old = "2020-01-01T10:00:00.000Z";
    await repository.updateRun({
      tenantId: actor.tenantId, runId: historical.id, answers: [], collectionInstruments: { collectionOdometerKm: 58_422 },
    });
    const outdated = await sync(reading(58_421, old));
    assert.equal(outdated.conflicts[0]?.error?.reason, "checklist_answer_conflict");
    assert.equal((outdated.conflicts[0]?.conflict?.local.payload as { value: number })?.value, 58_421);
    assert.equal(outdated.conflicts[0]?.conflict?.remote?.value, 58_422);
    const version = String(outdated.conflicts[0]?.conflict?.remote?.version);
    assert.equal((await sync(reading(58_421, old, version))).accepted.length, 1);
    const versionChanged = await sync(reading(58_424, new Date().toISOString(), version));
    assert.equal(versionChanged.conflicts[0]?.error?.reason, "checklist_answer_conflict");
    assert.equal((await repository.getRun(actor.tenantId, historical.id))?.run.collectionOdometerKm, 58_421);
    const fresh = await create();
    const neverSynced = reading(58_420, old);
    assert.equal((await sync({ ...neverSynced, payload: { ...neverSynced.payload, run_id: fresh.id } })).accepted.length, 1);
  });

  await t.test("Chave de coleta não grava em outra vistoria depois do reinício", async () => {
    const source = await create();
    const target = (await repository.createRun({
      tenantId: actor.tenantId, actorUserId: actor.userId, checklistId: template.id, role: "generic", answers: [],
    }, template)).run;
    const original = action("collection-odometer", 58_423);
    const apply = (entry: typeof original) => syncMobileChecklistActions(actor, { actions: [entry] }, async () => service);
    assert.equal((await apply({ ...original, payload: { ...original.payload, run_id: source.id } })).accepted.length, 1);
    resetMobileChecklistSyncRuntimeForTests();
    const otherForm = { ...original, payload: { run_id: target.id, component_id: template.components[0]!.id, value: 58_424 } };
    const changed = await apply(otherForm);
    assert.equal(changed.conflicts.length, 1, JSON.stringify(changed));
    assert.deepEqual((await repository.getRun(actor.tenantId, target.id))?.answers, []);
    const secondActor = { ...actor, userId: randomUUID() };
    const applyAsSecond = () => syncMobileChecklistActions(secondActor, { actions: [otherForm] }, async () => service);
    const ownKey = await applyAsSecond();
    assert.equal(ownKey.accepted.length, 1, JSON.stringify(ownKey));

    resetMobileChecklistSyncRuntimeForTests();
    const before = await repository.getRun(actor.tenantId, target.id);
    const afterRestart = await apply(otherForm);
    assert.deepEqual(afterRestart.summary, { received: 1, accepted: 0, rejected: 0, conflicts: 1, already_applied: 0 });
    assert.equal(afterRestart.conflicts[0]?.error?.reason, "checklist_collection_action_conflict");
    assert.deepEqual(await repository.getRun(actor.tenantId, target.id), before);
    assert.equal(before?.answers[0]?.value, 58_424);
    assert.equal((await applyAsSecond()).already_applied.length, 1);
  });

  const denied = await syncMobileChecklistActions(
    { ...actor, tenantId: randomUUID() },
    { actions: [action("collection-odometer", 123)] },
    async () => service,
  );
  assert.equal(denied.rejected[0]?.error?.reason, "checklist_run_not_found");
  const signed = await service.completeRun(actor, run.id, { hasDivergence: false });
  const successor = await service.reopenRun(actor, run.id, { reason: "Conferir a quilometragem." });
  const updated = await service.updateRun(actor, successor.run.run.id, {
    answers: [{
      componentId: "collection-odometer", value: null, metadata: {},
      expectedVersion: successor.run.run.updatedAt.toISOString(),
    }],
    answerChannel: "sync",
  }, { actionId: randomUUID(), fingerprint: "clear-odometer", capturedAt: new Date().toISOString() });
  assert.deepEqual(readCollectionInstruments(updated.run, template.components, updated.answers), { odometerKm: null, fuelLevel: "quarter" });
  assert.deepEqual(readCollectionInstruments(signed.run, template.components, signed.answers), { odometerKm: 58_421, fuelLevel: "quarter" });
  assert.deepEqual(readCollectionInstruments((await repository.getRun(actor.tenantId, run.id))!.run, template.components, []),
    { odometerKm: 58_421, fuelLevel: "quarter" });
});

test("Recepção usa o KM da coleta só quando falta a leitura do pátio", async () => {
  const repository = new InMemoryChecklistRepository();
  const reach = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
  const checklists = new ChecklistService(repository, undefined, undefined, undefined, reach);
  const links = new InMemoryImpoundChecklistLinkRepository();
  const service = new ImpoundChecklistLinkService(links, async () => checklists, reach);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"] as const, permissions: ["checklist_runs:read"] as const };
  const processId = randomUUID();
  links.registerYardProcessForTests(actor.tenantId, processId, "LIGHT", { yardId: randomUUID() });
  const draft = await checklists.createTemplate(actor, {
    name: "Vistoria com leitura", type: "custom", schema: {},
    components: [{ componentKey: "vistoriacarro.vi_km", type: "observation", label: "Leitura na coleta", required: false, config: {}, validationRules: {}, visibilityRules: {} }],
  });
  const model = await checklists.publishTemplate(actor, draft.id, undefined, [{ role: "collection", vehicleInspectionType: "CAR" }]);
  const componentId = model.components[0]!.id;

  async function register(role: "collection" | "custody_yard", value: string | null) {
    const { run } = await repository.createRun({
      tenantId: actor.tenantId, actorUserId: actor.userId, checklistId: model.id, role,
      answers: value === null ? [] : [{ componentId, value, metadata: {} }],
    }, model);
    await repository.completeRun(actor.tenantId, run.id, actor.userId, "completed", { meterCompletion: false });
    links.registerChecklistRunForTests({ ...run, status: "completed", completedAt: new Date() });
    await links.createLink({ tenantId: actor.tenantId, processId, checklistRunId: run.id, linkSource: "AUTO" });
  }

  await register("collection", "58421");
  assert.deepEqual((await service.listChecklistRuns(actor, processId))[0]?.collectionInstruments,
    { odometerKm: 58_421, fuelLevel: null });
  const onlyCollection = await service.getEntryInspectionSuggestion(actor, processId);
  assert.equal(onlyCollection?.fields.hodometro, "58421");
  assert.equal(onlyCollection?.fields.hodometroOrigem, "coleta");

  await register("custody_yard", "58503");
  const yardPriority = await service.getEntryInspectionSuggestion(actor, processId);
  assert.equal(yardPriority?.fields.hodometro, "58503");
  assert.equal(yardPriority?.fields.hodometroOrigem, undefined);
});
