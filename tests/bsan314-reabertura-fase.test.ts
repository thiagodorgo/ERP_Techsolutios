import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// B-SAN3-14 (R-A3) — A VISTORIA REABERTA HERDA A FASE DA ANTERIOR (repositório em memória).
//
// A reabertura cria uma versão NOVA da mesma vistoria. Antes deste bloco ela nascia sem fase: a entrega reaberta
// voltava como "vistoria sem fase", que o app lê como coleta. Com a entrega passando a nascer no despacho, isso
// trocaria a fase de uma prova. O mesmo caso no Prisma está em `tests/bsan314-provisao-entrega-db.test.ts` (T3).
//
// Em memória: as linhas abaixo rodam ANTES de qualquer módulo de src (o `env` é congelado no 1º import).
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

async function montar(assigned?: { workOrderId: string; userId: string }) {
  const { ChecklistService, InMemoryChecklistRepository } = await import("../src/modules/checklists/index.js");
  const actor = { tenantId: randomUUID(), userId: randomUUID(), permissions: ["checklist_runs:execute_collection_exception"] };
  // A OS existe e está no alcance: o que se mede aqui é a fase na reabertura, não o recorte da OS (F21 tem suíte própria).
  const { WorkOrderError } = await import("../src/modules/work-orders/work-order.types.js");
  const workOrders = {
    getForMutation: async (_actor: unknown, id: string) => ({ id }),
    yardReadScopeFor: async () => undefined,
    getForAssignedRead: async (candidate: { userId: string }, id: string) => {
      if (assigned?.userId !== candidate.userId || assigned.workOrderId !== id) {
        throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Ordem não encontrada.");
      }
      return { id };
    },
  };
  const repository = new InMemoryChecklistRepository();
  const service = new ChecklistService(repository, async () => workOrders as never);
  const template = await service.createTemplate(actor, {
    name: "Vistoria do Veículo",
    type: "towing_collection",
    schema: {},
    components: [
      {
        type: "observation",
        label: "Observações do guincheiro",
        required: false,
        config: {},
        validationRules: {},
        visibilityRules: {},
      },
    ],
  });
  await service.publishTemplate(actor, template.id, undefined, regraSemEfeito());
  return { service, repository, actor, templateId: template.id, componentId: template.components[0]!.id };
}

test("reabrir a entrega concluída gera versão com role delivery", async () => {
  const { service, actor, templateId } = await montar();
  const entrega = await service.createRun(actor, {
    checklistId: templateId,
    relatedEntityType: "work_order",
    relatedEntityId: randomUUID(),
    role: "delivery",
    answers: [],
    collectionJustification: "Não foi possível concluir no local.",
  });
  await service.completeRun(actor, entrega.id, { hasDivergence: false });

  const reaberta = await service.reopenRun(actor, entrega.id, { reason: "Foto do para-choque saiu ilegível" });

  assert.equal(reaberta.run.run.role, "delivery", "a versão reaberta da entrega perdeu a fase");
  assert.equal(reaberta.run.run.reopenedFromRunId, entrega.id);
  assert.equal(reaberta.run.run.reopenReason, "Foto do para-choque saiu ilegível");
  await service.completeRun(actor, reaberta.run.run.id, { hasDivergence: false });
  assert.equal((await service.getRun(actor, entrega.id)).run.collectionJustification, "Não foi possível concluir no local.");
  assert.equal((await service.getRun(actor, reaberta.run.run.id)).run.collectionJustification, undefined);
  // A lista que o app lê (sem filtro de fase) mostra as duas versões com a mesma fase.
  const lista = await service.listRunsForWorkOrder(actor, entrega.relatedEntityId, undefined, { roleAware: true });
  assert.deepEqual(
    lista.map((run) => run.role).sort(),
    ["delivery", "delivery"],
  );
});

test("reabrir a coleta mantém a coleta, e a vistoria sem fase (legada) continua sem fase", async () => {
  const { service, actor, templateId } = await montar();
  const coleta = await service.createRun(actor, { checklistId: templateId, role: "collection", answers: [], collectionJustification: "Não foi possível concluir no local." });
  await service.completeRun(actor, coleta.id, { hasDivergence: false });
  const coletaReaberta = await service.reopenRun(actor, coleta.id, { reason: "Faltou a foto da placa" });
  assert.equal(coletaReaberta.run.run.role, "collection");

  // Legado: a vistoria anterior à fase NÃO ganha fase inventada na reabertura (D-007).
  const legada = await service.createRun(actor, { checklistId: templateId, answers: [], collectionJustification: "Não foi possível concluir no local." });
  await service.completeRun(actor, legada.id, { hasDivergence: false });
  const legadaReaberta = await service.reopenRun(actor, legada.id, { reason: "Assinatura borrada" });
  assert.equal(legadaReaberta.run.run.role, undefined);
});

test("P-COLETA-FASE-GENERIC / P-COLETA-TESTE-SUPERVISOR: coleta legada exige gestão e justificativa", async () => {
  const { service, actor, templateId, componentId } = await montar();
  const run = await service.provisionDispatchRun(actor, {
    checklistId: templateId,
    clientRunKey: "despacho-vistoria-legada",
    relatedEntityType: "work_order",
    relatedEntityId: randomUUID(),
    role: "generic",
  });
  const patch = { answers: [{ componentId, value: "Veículo sem avarias", metadata: {} }] };
  for (const role of ["legacy_yard_supervisor", "operator"] as const) {
    const reader = { ...actor, userId: randomUUID(), permissions: ROLE_PERMISSIONS[role] };
    await assert.rejects(service.updateRun(reader, run.id, patch), {
      statusCode: 403, reason: "collection_execution_permission_required",
    }, role);
    await assert.rejects(service.completeRun(reader, run.id, { hasDivergence: false }), {
      statusCode: 403, reason: "collection_execution_permission_required",
    }, role);
  }
  await assert.rejects(service.updateRun({ ...actor, roles: ["legacy_yard_supervisor"] }, run.id, patch), {
    statusCode: 403, reason: "collection_execution_permission_required",
  });
  await assert.rejects(service.updateRun(actor, run.id, patch), {
    statusCode: 409, reason: "collection_justification_required",
  });
  const current = await service.getRun(actor, run.id);
  assert.deepEqual(current.answers, []);
  assert.equal(current.run.completedAt, undefined);
  assert.equal(current.run.role, "generic");

  await service.recordCollectionJustification(actor, run.id, "Sem sinal para enviar a vistoria no local.");
  await service.updateRun(actor, run.id, patch);
  await service.completeRun(actor, run.id, { hasDivergence: false });
  const completed = await service.getRun(actor, run.id);
  assert.equal(completed.answers[0]?.value, "Veículo sem avarias");
  assert.ok(completed.run.completedAt);
});

test("T-02 a justificativa tem entre 5 e 500 caracteres nas duas entradas web", async () => {
  const { parseCreateChecklistRunDto, parseCreateCollectionJustificationDto } = await import(
    "../src/modules/checklists/checklist.validator.js"
  );
  for (const reason of ["   ", "1234", "a".repeat(501)]) {
    assert.throws(() => parseCreateChecklistRunDto({ checklistId: "modelo", collectionJustification: reason }));
    assert.throws(() => parseCreateCollectionJustificationDto({ reason }));
  }
  const reason = "  Falhou a conexão no local.   ";
  assert.equal(parseCreateChecklistRunDto({ checklistId: "modelo", collectionJustification: reason }).collectionJustification, reason.trim());
  assert.equal(parseCreateCollectionJustificationDto({ reason }).reason, reason.trim());
});

test("T-05 o repositório recusa o primeiro motivo de uma vistoria que já terminou no campo", async () => {
  const { service, repository, actor, templateId } = await montar();
  const run = await service.provisionDispatchRun(actor, {
    checklistId: templateId,
    clientRunKey: "coleta-feita-no-local",
    relatedEntityType: "work_order",
    relatedEntityId: randomUUID(),
    role: "collection",
  });
  const field = { ...actor, roles: ["field_technician"] as const, permissions: ["checklist_runs:complete"] as const };
  await service.completeRun(field, run.id, { hasDivergence: false });
  await assert.rejects(repository.recordCollectionJustification({
    tenantId: actor.tenantId, runId: run.id, actorUserId: actor.userId, reason: "Motivo apresentado após a conclusão.",
  }), { statusCode: 409, reason: "checklist_run_locked" });
  assert.equal((await service.getRun(actor, run.id)).run.collectionJustification, undefined);
});

test("T-05 repetir o início justificado mantém uma vistoria por organização, ator e ação", async () => {
  const { service, actor, templateId } = await montar();
  const request = {
    checklistId: templateId,
    answers: [],
    collectionJustification: "Sem sinal na estrada.",
    collectionStartActionId: randomUUID(),
  };
  const first = await service.createRun(actor, request);
  const replay = await service.createRun(actor, request);
  assert.equal(replay.id, first.id);
  await assert.rejects(service.createRun(actor, { ...request, collectionJustification: "Falha na câmera." }), {
    statusCode: 409, reason: "collection_start_conflict",
  });
  assert.deepEqual((await service.listRuns(actor)).map((run) => run.id), [first.id]);
  const anotherManager = await service.createRun({ ...actor, userId: randomUUID() }, request);
  assert.notEqual(anotherManager.id, first.id);
});

test("T-03 fase específica prevalece e apenas o tipo congelado identifica uma fase genérica", async () => {
  const { isCollectionExceptionRun } = await import("../src/modules/checklists/checklist.types.js");
  assert.equal(isCollectionExceptionRun({ role: "collection", executionTemplateType: "custom" }), true);
  assert.equal(isCollectionExceptionRun({ role: "delivery", executionTemplateType: "custom" }), true);
  assert.equal(isCollectionExceptionRun({ role: "custody_yard", executionTemplateType: "towing_collection" }), false);
  assert.equal(isCollectionExceptionRun({ role: "custody_exit", executionTemplateType: "towing_delivery" }), false);
  assert.equal(isCollectionExceptionRun({ role: "generic", executionTemplateType: "towing_delivery" }), true);
  assert.equal(isCollectionExceptionRun({ role: "generic", executionTemplateType: "custom" }), false);
  assert.equal(isCollectionExceptionRun({ role: "generic" }), false);
  assert.equal(isCollectionExceptionRun({}), false);
});

test("T-04 gestão com papel de técnico só usa o fluxo de campo se estiver atribuída à OS", async () => {
  const assigned = { userId: randomUUID(), workOrderId: randomUUID() };
  const { service, actor, templateId } = await montar(assigned);
  const run = await service.provisionDispatchRun(actor, {
    checklistId: templateId, clientRunKey: "despacho-atribuido", relatedEntityType: "work_order",
    relatedEntityId: assigned.workOrderId, role: "generic",
  });
  const profile = {
    roles: ["manager", "field_technician"] as const,
    permissions: ["checklist_runs:complete", "checklist_runs:execute_collection_exception"] as const,
  };
  await assert.rejects(service.completeRun({ ...actor, ...profile }, run.id, { hasDivergence: false }), {
    statusCode: 409, reason: "collection_justification_required",
  });
  const result = await service.completeRun({ tenantId: actor.tenantId, userId: assigned.userId, ...profile }, run.id, {
    hasDivergence: false,
  });
  assert.equal(result.run.status, "completed");
  assert.equal(result.run.collectionJustification, undefined);
});
