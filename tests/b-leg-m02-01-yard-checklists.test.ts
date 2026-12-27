import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import {
  InMemoryChecklistApplicabilityRepository,
} from "../src/modules/checklists/applicability/checklist-applicability.repository.js";
import { resolveYardChecklistApplicability } from "../src/modules/checklists/applicability/checklist-applicability.resolution.js";
import {
  createMemoryChecklistService,
  resetChecklistRuntimeForTests,
} from "../src/modules/checklists/checklist.service.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { resolveYardVehicleInspectionType } from "../src/modules/checklists/yard-checklist.types.js";
import {
  createMemoryImpoundChecklistLinkService,
  getMemoryImpoundChecklistLinkRepositoryForTests,
  resetImpoundChecklistLinkRuntimeForTests,
} from "../src/modules/impound/impound.checklist-link.service.js";
import { ImpoundChecklistLinkError } from "../src/modules/impound/impound.checklist-link.types.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

const actor = () => ({
  tenantId: randomUUID(),
  userId: randomUUID(),
  roles: ["field_technician"] as const,
  permissions: [
    "impound:yard_checklist_create",
    "checklist_runs:read",
    "checklist_runs:update",
    "checklist_runs:complete",
  ] as const,
});

test("catálogo preserva os quatro formulários legados, S/N/A, métricas e duas assinaturas", () => {
  assert.deepEqual(
    YARD_CHECKLIST_TEMPLATE_DEFINITIONS.map((item) => item.vehicleInspectionType),
    ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"],
  );

  for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
    const signatures = definition.components.filter((component) => component.type === "signature");
    assert.ok(signatures.length >= 2, `${definition.vehicleInspectionType} precisa das duas assinaturas`);
    assert.ok(definition.components.some((component) => component.sourceColumn.includes("obs")));
    assert.ok(
      definition.components
        .filter((component) => component.type === "single_choice")
        .every((component) => JSON.stringify(component.config).includes('["S","N","A"]')),
    );
  }

  const motorcycle = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.find((item) => item.vehicleInspectionType === "MOTORCYCLE")!;
  assert.ok(motorcycle.components.some((item) => item.sourceColumn === "vi_manete"));
  assert.ok(motorcycle.components.some((item) => item.sourceColumn === "vi_bau"));
  const truck = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.find((item) => item.vehicleInspectionType === "TRUCK")!;
  assert.ok(truck.components.some((item) => item.sourceColumn === "vi_tacografo"));
  assert.ok(truck.components.some((item) => item.sourceColumn === "vi_tanque"));
  const car = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.find((item) => item.vehicleInspectionType === "CAR")!;
  assert.ok(car.components.some((item) => item.key === "vistoria.vev_abs"), "item VEV_* da época antiga");
  assert.ok(car.components.some((item) => item.key === "vistoria1.vi_rodoar"), "item vi_* da primeira época");
});

test("tipo cadastrado escolhe o formulário sem seleção manual e desconhecido recusa", () => {
  assert.equal(resolveYardVehicleInspectionType({ category: "MOTORCYCLE", name: "Moto" }), "MOTORCYCLE");
  assert.equal(resolveYardVehicleInspectionType({ category: "CAR", name: "Automóvel" }), "CAR");
  assert.equal(resolveYardVehicleInspectionType({ category: "TRUCK", name: "Caminhão baú" }), "TRUCK");
  assert.equal(resolveYardVehicleInspectionType({ category: "TRUCK", name: "Semirreboque" }), "TRAILER");
  assert.equal(resolveYardVehicleInspectionType({ category: "BOAT", name: "Barco" }), undefined);
});

test("aplicabilidade de pátio isola tipo e fase sem interferir na coleta do guincho", async () => {
  const repository = new InMemoryChecklistApplicabilityRepository();
  const tenantId = randomUUID();
  const carTemplate = randomUUID();
  const truckTemplate = randomUUID();
  await repository.create({ tenantId, templateId: carTemplate, vehicleInspectionType: "CAR", role: "custody_yard" });
  await repository.create({ tenantId, templateId: truckTemplate, vehicleInspectionType: "TRUCK", role: "custody_yard" });
  await repository.create({ tenantId, templateId: randomUUID(), role: "collection" });

  const match = resolveYardChecklistApplicability(
    await repository.listActive(tenantId),
    { vehicleInspectionType: "TRUCK" },
    "custody_yard",
    new Set([carTemplate, truckTemplate]),
  );
  assert.equal(match?.templateId, truckTemplate);
  assert.equal(match?.role, "custody_yard");
});

async function setupYard() {
  resetChecklistRuntimeForTests();
  resetImpoundChecklistLinkRuntimeForTests();
  const tenantActor = actor();
  const checklists = createMemoryChecklistService();
  const draft = await checklists.createTemplate(tenantActor, {
    name: "Vistoria de pátio — Caminhão",
    type: "custom",
    schema: { vehicleInspectionType: "TRUCK" },
    components: [
      { componentKey: "estado", type: "single_choice", label: "Estado", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
      { componentKey: "combustivel", type: "observation", label: "Combustível", required: false, config: {}, validationRules: {}, visibilityRules: {} },
      { componentKey: "assinatura_1", type: "signature", label: "Assinatura do vistoriador", required: false, config: {}, validationRules: {}, visibilityRules: {} },
      { componentKey: "assinatura_2", type: "signature", label: "Assinatura do responsável", required: false, config: {}, validationRules: {}, visibilityRules: {} },
    ],
  });
  const template = await checklists.publishTemplate(tenantActor, draft.id, undefined, regraSemEfeito());
  const repository = getMemoryImpoundChecklistLinkRepositoryForTests();
  const processId = randomUUID();
  repository.registerYardProcessForTests(tenantActor.tenantId, processId, "TRUCK");
  repository.registerYardTemplateForTests(tenantActor.tenantId, "TRUCK", "custody_yard", template.id);
  repository.registerYardTemplateForTests(tenantActor.tenantId, "TRUCK", "custody_exit", template.id);
  return {
    tenantActor,
    checklists,
    template,
    processId,
    repository,
    service: createMemoryImpoundChecklistLinkService(),
  };
}

test("caminhão sem OS cria entrada e vínculo AUTO no dossiê; segunda ativa recebe 409", async () => {
  const context = await setupYard();
  const run = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  assert.equal(run.relatedEntityType, "impound_process");
  assert.equal(run.relatedEntityId, context.processId);
  assert.equal(run.role, "custody_yard");
  const dossier = await context.service.listChecklistRuns(context.tenantActor, context.processId);
  assert.deepEqual(dossier.map((item) => [item.id, item.role]), [[run.id, "custody_yard"]]);

  await assert.rejects(
    context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" }),
    (error: unknown) => error instanceof ImpoundChecklistLinkError && error.reason === "yard_checklist_already_active",
  );
});

test("vistoria de saída cria run custody_exit e vínculo AUTO separado no dossiê", async () => {
  const context = await setupYard();
  const entry = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  const exit = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "exit" });

  assert.notEqual(exit.id, entry.id);
  assert.equal(exit.relatedEntityType, "impound_process");
  assert.equal(exit.relatedEntityId, context.processId);
  assert.equal(exit.role, "custody_exit");

  const dossier = await context.service.listChecklistRuns(context.tenantActor, context.processId);
  assert.equal(dossier.length, 2);
  assert.deepEqual(
    Object.fromEntries(dossier.map((item) => [item.role, item.id])),
    { custody_yard: entry.id, custody_exit: exit.id },
  );

  await assert.rejects(
    context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "exit" }),
    (error: unknown) => error instanceof ImpoundChecklistLinkError && error.reason === "yard_checklist_already_active",
  );
});

test("reenvio de entrada concluída cria versão e preserva a original", async () => {
  const context = await setupYard();
  const original = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  await context.checklists.completeRun(context.tenantActor, original.id, { hasDivergence: false });

  const version = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  assert.notEqual(version.id, original.id);
  assert.equal(version.reopenedFromRunId, original.id);
  const originalDetails = await context.checklists.getRun(context.tenantActor, original.id);
  assert.equal(originalDetails.run.status, "completed");
});

test("resposta vazia continua registrada e é distinta de item ausente", async () => {
  const context = await setupYard();
  const run = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  const fuel = context.template.components.find((component) => component.componentKey === "combustivel")!;
  await context.checklists.updateRun(context.tenantActor, run.id, {
    answers: [{ componentId: fuel.id, value: "", metadata: {} }],
  });
  const details = await context.checklists.getRun(context.tenantActor, run.id);
  assert.equal(details.answers.length, 1);
  assert.equal(details.answers[0]?.value, "");
  assert.equal(details.answers.some((answer) => answer.componentId !== fuel.id), false);
});

test("isolamento: processo de outra organização responde como inexistente", async () => {
  const context = await setupYard();
  await assert.rejects(
    context.service.createYardChecklistRun({ ...context.tenantActor, tenantId: randomUUID() }, context.processId, { phase: "entry" }),
    (error: unknown) => error instanceof ImpoundChecklistLinkError && error.statusCode === 404,
  );
});

test("C03 concede ao técnico somente a porta dedicada da vistoria de pátio", () => {
  const permissions = new Set<string>(ROLE_PERMISSIONS.field_technician);
  assert.ok(permissions.has("impound:yard_checklist_create"), "porta server-driven do pátio");
  assert.equal(permissions.has("impound:inspect"), false, "vistoria de recepção continua reservada à gestão");
  assert.equal(permissions.has("checklist_runs:create"), false, "criação genérica mobile/sync continua fechada");
  for (const permission of ["checklist_runs:update", "checklist_runs:complete"] as const) {
    assert.ok(permissions.has(permission), permission);
  }
  assert.equal(permissions.has("checklist_runs:reopen"), false, "reabertura genérica continua reservada à gestão");
});
