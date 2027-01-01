import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { compareYardEntryExit } from "../src/modules/checklists/yard-checklist-comparison.js";
import { assertYardExitAcknowledgement, createMemoryChecklistService, getMemoryChecklistRepositoryForTests, resetChecklistRuntimeForTests } from "../src/modules/checklists/checklist.service.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import {
  ImpoundChecklistLinkService,
  createMemoryImpoundChecklistLinkService,
  getMemoryImpoundChecklistLinkRepositoryForTests,
  resetImpoundChecklistLinkRuntimeForTests,
} from "../src/modules/impound/impound.checklist-link.service.js";
import { isAutomaticallyManagedReleaseRequirement } from "../src/modules/release/release-document-requirements.js";
import { ReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

const yardActor = () => ({
  tenantId: randomUUID(),
  userId: randomUUID(),
  roles: ["manager"] as const,
  permissions: [
    "impound:yard_checklist_create",
    "impound:read",
    "checklist_runs:read",
    "checklist_runs:update",
    "checklist_runs:complete",
    "checklist_runs:acknowledge",
    "checklist_runs:reopen",
    "impound:transition",
  ] as const,
});

test("T-01 cria saída custody_exit dos quatro tipos sem OS e preserva versões", async () => {
  resetImpoundChecklistLinkRuntimeForTests();
  const actor = yardActor();
  const checklists = createMemoryChecklistService();
  const links = getMemoryImpoundChecklistLinkRepositoryForTests();
  const yard = createMemoryImpoundChecklistLinkService();

  for (const vehicleType of ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"] as const) {
    const draft = await checklists.createTemplate(actor, {
      name: `Vistoria ${vehicleType}`,
      type: "custom",
      schema: { vehicleInspectionType: vehicleType },
      components: [{ componentKey: "estado", type: "single_choice", label: "Estado", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} }],
    });
    const template = await checklists.publishTemplate(actor, draft.id, undefined, regraSemEfeito());
    const processId = randomUUID();
    links.registerYardProcessForTests(actor.tenantId, processId, vehicleType, { hasServiceOrder: false });
    links.registerYardTemplateForTests(actor.tenantId, vehicleType, "custody_yard", template.id);
    links.registerYardTemplateForTests(actor.tenantId, vehicleType, "custody_exit", template.id);
    const entry = await yard.createYardChecklistRun(actor, processId, { phase: "entry" });
    const exit = await yard.createYardChecklistRun(actor, processId, { phase: "exit" });
    assert.equal(exit.role, "custody_exit");
    assert.notEqual(exit.id, entry.id);
    await checklists.completeRun(actor, exit.id, { hasDivergence: false });
    const successor = await yard.createYardChecklistRun(actor, processId, { phase: "exit" });
    assert.equal(successor.reopenedFromRunId, exit.id);
    assert.equal((await checklists.getRun(actor, exit.id)).run.status, "completed");
    const resolved = await yard.getYardChecklistComparison(actor, processId);
    assert.equal(resolved.entryRunId, entry.id);
    assert.equal(resolved.exitRunId, successor.id);
  }
});


test("T-04W-1 e T-04W-2: a vistoria web inicia sem a chave genérica e reaproveita a saída vinculada", async (t) => {
  resetImpoundChecklistLinkRuntimeForTests();
  const setup = yardActor();
  // A chegada também é do operador (D-DONO-0101). Aqui o ator vai sem ela, para provar que a saída web não depende dela.
  const arrivalKeys = ["impound:yard_checklist_create", "checklist_runs:update", "checklist_runs:complete", "checklist_runs:acknowledge"] as const;
  for (const permission of arrivalKeys) assert.ok(ROLE_PERMISSIONS.legacy_yard_operator.includes(permission), permission);
  const actor = { ...setup, roles: ["legacy_yard_operator"] as const,
    permissions: ROLE_PERMISSIONS.legacy_yard_operator.filter((permission) => !(arrivalKeys as readonly string[]).includes(permission)) };
  const checklists = createMemoryChecklistService();
  const links = getMemoryImpoundChecklistLinkRepositoryForTests();
  const yardId = randomUUID();
  const yard = new ImpoundChecklistLinkService(links, async () => checklists, {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }],
  });
  const draft = await checklists.createTemplate(setup, {
    name: "Vistoria de saída", type: "custom", schema: { vehicleInspectionType: "CAR" },
    components: [{ componentKey: "estado", type: "single_choice", label: "Estado", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} }],
  });
  const template = await checklists.publishTemplate(setup, draft.id, undefined, regraSemEfeito());
  const processId = randomUUID();
  links.registerYardProcessForTests(actor.tenantId, processId, "CAR", { yardId, hasServiceOrder: false });
  const otherProcessId = randomUUID();
  links.registerYardProcessForTests(actor.tenantId, otherProcessId, "CAR", { yardId: randomUUID(), hasServiceOrder: false });
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_yard", template.id);
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_exit", template.id);
  links.registerYardExitRecipientForTests(actor.tenantId, processId, randomUUID(), {
    releaseId: randomUUID(), releaseCreatedAt: new Date(0),
  });

  assert.ok(actor.permissions.includes("impound:yard_exit_checklist_execute"));
  for (const permission of ["impound:yard_checklist_create", "checklist_runs:create", "checklist_runs:update", "checklist_runs:complete", "checklist_runs:acknowledge"] as const) {
    assert.equal(actor.permissions.includes(permission), false, permission);
  }
  for (const role of ["field_technician", "legacy_consultation"] as const) {
    assert.equal((ROLE_PERMISSIONS[role] as readonly string[]).includes("impound:yard_exit_checklist_execute"), false, role);
  }

  const entry = await yard.createYardChecklistRun(setup, processId, { phase: "entry" });
  const start = (target = processId) => yard.createYardChecklistRun(actor, target, { phase: "exit" }, { startExitOnly: true });
  await assert.rejects(() => start(otherProcessId), { statusCode: 404, reason: "process_not_found" });
  const app = express();
  app.use(express.json(), attachAuthenticatedActor(), createImpoundRouter(undefined, undefined, async () => yard));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => closeServer(server));
  const url = (await getBaseUrl(server)) + "/impound-processes/" + processId + "/yard-exit-checklist";
  const startViaApi = (role: string, permissions?: readonly string[]) => fetch(url, {
    method: "POST",
    headers: {
      "x-tenant-id": actor.tenantId,
      "x-user-id": actor.userId,
      "x-role": role,
      ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
    },
  });
  const denied = await startViaApi("tenant_admin", ["impound:read", "checklist_runs:read", "checklist_runs:create"]);
  assert.equal(denied.status, 403, await denied.text());
  const unreadable = await startViaApi("legacy_yard_operator", ["impound:yard_exit_checklist_execute"]);
  assert.equal(unreadable.status, 403, await unreadable.text());
  const generic = await fetch(url.replace("/yard-exit-checklist", "/checklist-runs"), {
    method: "POST",
    headers: { "content-type": "application/json", "x-tenant-id": actor.tenantId, "x-user-id": actor.userId, "x-role": "tenant_admin" },
    body: JSON.stringify({ phase: "exit" }),
  });
  assert.equal(generic.status, 422, "J2-1: a porta geral não abre a saída");
  assert.equal((await yard.listChecklistRuns(actor, processId)).some(({ role }) => role === "custody_exit"), false);

  const response = await startViaApi("legacy_yard_operator", actor.permissions);
  const result = await response.json() as { data?: { id: string; phase: string } };
  assert.equal(response.status, 201, JSON.stringify(result));
  assert.equal(result.data?.phase, "exit");
  assert.ok(result.data?.id);
  const { run: exit } = await checklists.getRun(actor, result.data.id);
  assert.equal(exit.role, "custody_exit");
  assert.equal((await yard.listChecklistRuns(actor, processId)).find(({ id }) => id === exit.id)?.id, exit.id);
  await assert.rejects(start, { statusCode: 409, reason: "yard_checklist_already_active" });
  await assert.rejects(checklists.updateRun(actor, entry.id, {
    answers: [{ componentId: template.components[0]!.id, value: "S", metadata: {} }],
  }), { statusCode: 403 });
  const saved = await checklists.updateRun(actor, exit.id, {
    answers: [{ componentId: template.components[0]!.id, value: "A", metadata: {} }],
  });
  assert.equal(saved.answers[0]?.value, "A");
  const completed = await checklists.completeRun(actor, exit.id, { hasDivergence: false });
  assert.equal(completed.run.status, "completed");
  await assert.rejects(
    () => yard.createYardChecklistRun(setup, processId, { phase: "exit" }, { startExitOnly: true }),
    { statusCode: 409, reason: "yard_checklist_already_active" },
    "o início web deve preservar a vistoria até para quem pode reabrir pela operação explícita",
  );
  await assert.rejects(start, { statusCode: 409, reason: "yard_checklist_already_active" });
  assert.equal((await checklists.getRun(actor, exit.id)).run.status, "completed");
  assert.equal((await yard.getYardChecklistComparison(actor, processId)).exitRunId, exit.id);
});

test("T-02 preserva SNA km combustível assinatura e recusa com duas testemunhas", () => {
  for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
    assert.ok(definition.components.some((component) => component.type === "signature"));
    assert.ok(definition.components.some((component) => /km|combust/i.test(component.sourceColumn)) || definition.vehicleInspectionType === "TRAILER");
    assert.ok(definition.components.filter((component) => component.type === "single_choice").every((component) => JSON.stringify(component.config).includes('["S","N","A"]')));
  }
  const recipientPartyId = randomUUID();
  const context = {
    recipientPartyId,
    comparison: { entryRunId: "entry", exitRunId: "exit", entryStatus: "completed", exitStatus: "pending_acknowledgement", state: "comparable" as const, differences: [], acknowledgementStatus: "pending" as const },
  };
  assert.doesNotThrow(() => assertYardExitAcknowledgement(context, {
    message: "Recusa registrada",
    observation: "Avaria mostrada ao retirante",
    metadata: { recipientPartyId, refused: true, refusalReason: "Recusou assinar", witnesses: [randomUUID(), randomUUID()] },
  }));
});

test("T-03 compara vigentes por chave e mantém ausência distinta de zero", () => {
  const comparison = compareYardEntryExit({
    entry: {
      runId: "entry-run",
      templateVersion: 1,
      components: [
        { componentKey: "estado", label: "Estado", type: "single_choice", value: "S" },
        { componentKey: "km", label: "Quilometragem", type: "observation", value: null },
        { componentKey: "assinatura", label: "Assinatura", type: "signature", value: "opaque-entry" },
      ],
    },
    exit: {
      runId: "exit-run",
      templateVersion: 1,
      components: [
        { componentKey: "estado", label: "Estado", type: "single_choice", value: "N" },
        { componentKey: "km", label: "Quilometragem", type: "observation", value: 0 },
        { componentKey: "assinatura", label: "Assinatura", type: "signature", value: "opaque-exit" },
      ],
    },
  });

  assert.equal(comparison.state, "comparable");
  assert.deepEqual(comparison.differences, [
    { componentKey: "estado", label: "Estado", entryValue: "S", exitValue: "N", worsened: true },
    { componentKey: "km", label: "Quilometragem", entryValue: null, exitValue: 0, worsened: false },
  ]);
});

test("T-03 entrada ausente ou modelo incompatível nunca vira igualdade", () => {
  const exit = {
    runId: "exit-run",
    templateVersion: 2,
    components: [{ componentKey: "estado", label: "Estado", type: "single_choice" as const, value: "S" }],
  };

  assert.deepEqual(compareYardEntryExit({ exit }), { state: "missing_entry", differences: [] });
  assert.deepEqual(
    compareYardEntryExit({
      entry: { ...exit, runId: "entry-run", templateVersion: 1 },
      exit,
    }),
    { state: "incompatible_models", differences: [] },
  );
});

test("T-04 exige observação e ciência do retirante e troca vigente na reabertura", () => {
  const recipientPartyId = randomUUID();
  const context = {
    recipientPartyId,
    comparison: { entryRunId: "entry", exitRunId: "exit-v2", entryStatus: "completed", exitStatus: "pending_acknowledgement", state: "comparable" as const, differences: [{ componentKey: "estado", label: "Estado", entryValue: "S", exitValue: "N" }], acknowledgementStatus: "pending" as const },
  };
  assert.throws(() => assertYardExitAcknowledgement(context, { message: "Ciente", metadata: { recipientPartyId } }));
  assert.throws(() => assertYardExitAcknowledgement(context, { message: "Ciente", observation: "mudou", metadata: { recipientPartyId: randomUUID() } }));
  assert.throws(() => assertYardExitAcknowledgement(context, { message: "Recusou", observation: "mudou", metadata: { recipientPartyId, refused: true, refusalReason: "recusou", witnesses: [randomUUID()] } }));
});

test("T-05 requisito YARD_EXIT_INSPECTION é derivado e não aceita satisfação manual", async () => {
  assert.equal(isAutomaticallyManagedReleaseRequirement("YARD_EXIT_INSPECTION"), true);
  assert.equal(isAutomaticallyManagedReleaseRequirement("OPTIONAL_PROFILE_NOTE"), false);

  resetImpoundRuntimeForTests();
  resetReleaseRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Sem placa",
    completedAt: new Date(),
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });

  const releaseRepository = getMemoryReleaseRepositoryForTests();
  releaseRepository.setProfileRequirementsForTests(tenantId, profileId, [
    { code: "YARD_EXIT_INSPECTION", label: "Vistoria de saída", required: true },
  ]);
  const view = await releaseRepository.startReleaseAtomic({
    tenantId,
    processId: process.id,
    expectedFrom: "ACTIVE_CUSTODY",
    kind: "STANDARD",
    requirements: [{ code: "YARD_EXIT_INSPECTION", label: "Vistoria de saída", required: true }],
    recipientName: "Retirante",
    occurredAt: new Date(),
    chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: null },
  });

  await releaseRepository.setRequirementCheck({
    tenantId,
    releaseId: view.release.id,
    code: "YARD_EXIT_INSPECTION",
    satisfied: true,
    actorId: undefined,
    occurredAt: new Date(),
  });

  const actor = { tenantId, userId: randomUUID() };
  let proof = false;
  const service = new ReleaseService(
    releaseRepository,
    impound,
    async () => undefined,
    async () => ({ examined: false, accrued: 0, errors: 0 }),
    undefined,
    { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never,
    async () => proof ? "satisfied" : "missing_exit",
  );

  const requested = await service.get(actor, process.id);
  assert.equal(requested.checks.find((check) => check.code === "YARD_EXIT_INSPECTION")?.satisfied, false);

  proof = true;
  const proven = await service.get(actor, process.id);
  assert.equal(proven.checks.find((check) => check.code === "YARD_EXIT_INSPECTION")?.satisfied, true);

  await assert.rejects(
    () => service.setRequirement(actor, process.id, { code: "YARD_EXIT_INSPECTION", satisfied: true }),
    (error: any) => error?.statusCode === 422 && error?.reason === "requirement_automatic",
  );

  releaseRepository.setProfileRequirementsForTests(tenantId, profileId, [
    { code: "YARD_EXIT_INSPECTION", label: "Vistoria de saída", required: false },
  ]);
  await assert.rejects(
    () => service.setRequirement(actor, process.id, { code: "YARD_EXIT_INSPECTION", satisfied: false }),
    (error: any) => error?.statusCode === 422 && error?.reason === "requirement_automatic",
  );
});

test("T-06 comparação devolve a ciência do retirante gravada na saída (B-LEG-M02-04 04c)", async () => {
  resetImpoundChecklistLinkRuntimeForTests();
  resetChecklistRuntimeForTests();
  const actor = yardActor();
  const checklists = createMemoryChecklistService();
  const links = getMemoryImpoundChecklistLinkRepositoryForTests();
  const yard = createMemoryImpoundChecklistLinkService();

  const draft = await checklists.createTemplate(actor, {
    name: "Vistoria CAR",
    type: "custom",
    schema: { vehicleInspectionType: "CAR" },
    components: [{ componentKey: "estado", type: "single_choice", label: "Estado", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} }],
  });
  const template = await checklists.publishTemplate(actor, draft.id, undefined, regraSemEfeito());
  const processId = randomUUID();
  links.registerYardProcessForTests(actor.tenantId, processId, "CAR", { hasServiceOrder: false });
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_yard", template.id);
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_exit", template.id);
  await yard.createYardChecklistRun(actor, processId, { phase: "entry" });
  const exit = await yard.createYardChecklistRun(actor, processId, { phase: "exit" });

  // Sem ciência gravada, a leitura deve devolver `acknowledgement: null` (o read é só exposição do que já está salvo).
  const without = await yard.getYardChecklistComparison(actor, processId);
  assert.equal(without.acknowledgement, null);

  // A via real exige liberação ativa (`YARD_EXIT_NO_ACTIVE_RELEASE`); aqui gravamos a ciência direto na memória
  // para testar a LEITURA do dado já persistido que a tela precisa (mensagem/observação/ator/instante).
  await getMemoryChecklistRepositoryForTests().createAcknowledgement(actor.tenantId, exit.id, actor.userId, {
    message: "Ciente",
    observation: "Avaria mostrada ao retirante",
    metadata: {},
  });

  const resolved = await yard.getYardChecklistComparison(actor, processId);
  assert.equal(resolved.acknowledgement?.acknowledgedBy, actor.userId);
  assert.equal(resolved.acknowledgement?.message, "Ciente");
  assert.equal(resolved.acknowledgement?.observation, "Avaria mostrada ao retirante");
  assert.ok(resolved.acknowledgement?.acknowledgedAt);
});

test("T-10 matriz real separa executar reabrir e liberar", () => {
  assert.ok(ROLE_PERMISSIONS.field_technician.includes("impound:yard_checklist_create"));
  assert.equal(ROLE_PERMISSIONS.field_technician.includes("checklist_runs:reopen"), false);
  assert.equal(ROLE_PERMISSIONS.field_technician.includes("impound:transition"), false);
  assert.ok(ROLE_PERMISSIONS.manager.includes("checklist_runs:reopen"));
  assert.ok(ROLE_PERMISSIONS.manager.includes("impound:transition"));
});

test("T04C-MODELO: comparação de duas vistorias concluídas conserva os rótulos da versão 2 após editar a 3", async () => {
  const actor = yardActor();
  const checklists = createMemoryChecklistService();
  const links = getMemoryImpoundChecklistLinkRepositoryForTests();
  const yard = createMemoryImpoundChecklistLinkService();
  const component = { componentKey: "estado", type: "single_choice" as const, label: "Estado original", required: false,
    config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} };
  const draft = await checklists.createTemplate(actor, {
    name: "Vistoria", type: "custom", schema: { vehicleInspectionType: "CAR" }, components: [component],
  });
  const template = await checklists.publishTemplate(actor, draft.id, undefined, regraSemEfeito());
  assert.equal(template.version, 2);
  const processId = randomUUID();
  links.registerYardProcessForTests(actor.tenantId, processId, "CAR", { hasServiceOrder: false });
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_yard", template.id);
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_exit", template.id);
  const entry = await yard.createYardChecklistRun(actor, processId, { phase: "entry" });
  const exit = await yard.createYardChecklistRun(actor, processId, { phase: "exit" });
  for (const [run, value] of [[entry, "S"], [exit, "A"]] as const) {
    await checklists.updateRun(actor, run.id, { answers: [{ componentId: template.components[0]!.id, value, metadata: {} }] });
  }
  const repository = getMemoryChecklistRepositoryForTests();
  for (const run of [entry, exit]) {
    const completed = await repository.completeRun(actor.tenantId, run.id, actor.userId, "completed", { meterCompletion: false });
    assert.equal(completed?.run.status, "completed");
  }
  const before = await yard.getYardChecklistComparison(actor, processId);
  assert.deepEqual(before.differences, [{ componentKey: "estado", label: "Estado original", entryValue: "S", exitValue: "A" }]);
  const renamed = await repository.updateTemplate({
    tenantId: actor.tenantId, actorUserId: actor.userId, checklistId: template.id, expectedUpdatedAt: template.updatedAt,
    components: [{ ...component, label: "Estado renomeado" }],
  });
  assert.ok(renamed);
  assert.equal(renamed.template.version, 2);
  assert.equal(renamed.template.components[0]?.label, "Estado renomeado");
  assert.deepEqual((await yard.getYardChecklistComparison(actor, processId)).differences, before.differences);
  const updated = await repository.updateTemplate({
    tenantId: actor.tenantId, actorUserId: actor.userId, checklistId: template.id, expectedUpdatedAt: renamed.updatedAt,
    components: [{ ...component, label: "Estado alterado", config: { options: ["S", "N", "A", "X"] } }],
  });
  assert.equal(updated?.template.version, 3);
  assert.deepEqual((await yard.getYardChecklistComparison(actor, processId)).differences, before.differences);
  for (const run of [entry, exit]) {
    const comparison = await checklists.getComparison(actor, run.id);
    assert.equal(comparison.template?.version, 2);
    assert.equal(comparison.template?.components[0]?.label, "Estado original");
  }
});
