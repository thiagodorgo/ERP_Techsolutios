import assert from "node:assert/strict";
import test from "node:test";
import { syncMobileWorkOrderActions } from "../src/modules/mobile/mobile-work-order-sync.js";

test("sync de etapa exige a permissão do despacho por item", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["work_orders:status"] };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "a", type: "field_dispatch.status_change", payload: { dispatch_id: "d", status: "arrived" } }] }, async () => ({} as never));
  assert.equal(result.rejected[0]?.error?.reason, "permission_required");
});

test("sync de etapa inválida é recusado sem acessar o despacho", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["work_orders:status", "field_dispatch:update"] };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "b", type: "field_dispatch.status_change", payload: { dispatch_id: "d", status: "cancelled" } }] }, async () => ({} as never));
  assert.equal(result.rejected[0]?.error?.reason, "invalid_stage");
});

test("sync de etapa aceita apenas ação associada ao despacho informado", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["work_orders:status", "field_dispatch:update"] };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "c", type: "field_dispatch.status_change", payload: { status: "arrived" } }] }, async () => ({} as never));
  assert.equal(result.rejected[0]?.error?.reason, "required_field");
});

test("permissão de despacho permite entrar no envelope para validar uma etapa", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "e", type: "field_dispatch.status_change", payload: { dispatch_id: "despacho", status: "cancelled" } }] }, async () => ({} as never));
  assert.equal(result.rejected[0]?.error?.reason, "invalid_stage");
});

test("ação offline válida produz resultado aceito ao aplicar a etapa", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  const calls: unknown[] = [];
  const deps = { dispatches: async () => ({ changeStageFromMobile: async (...args: unknown[]) => { calls.push(args); return { kind: "accepted", dispatchId: "despacho" }; } }) };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "f", type: "field_dispatch.status_change", payload: { dispatch_id: "despacho", status: "arrived" } }] }, async () => ({} as never), deps as never);
  assert.equal(result.summary.accepted, 1);
  assert.equal(calls.length, 1);
});

// O replay desta ação deve consultar o recibo durável antes de repetir o efeito.

test("reenvio da etapa consulta o serviço durável novamente", async () => {
  const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
  resetMobileWorkOrderSyncRuntimeForTests();
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  let calls = 0;
  const deps = { dispatches: async () => ({ changeStageFromMobile: async () => ({ kind: ++calls === 1 ? "accepted" : "already_applied", dispatchId: "despacho" }) }) };
  const body = { actions: [{ client_action_id: "replay-duravel", type: "field_dispatch.status_change", payload: { dispatch_id: "despacho", status: "arrived" } }] };
  await syncMobileWorkOrderActions(actor as never, body, async () => ({} as never), deps as never);
  const replay = await syncMobileWorkOrderActions(actor as never, body, async () => ({} as never), deps as never);
  assert.equal(calls, 2);
  assert.equal(replay.summary.already_applied, 1);
});

test("sync de etapa rejeita status que não é texto", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "status-array", type: "field_dispatch.status_change", payload: { dispatch_id: "d", status: ["arrived"] } }] }, async () => ({} as never));
  assert.equal(result.rejected[0]?.error?.reason, "invalid_stage");
});

test("quilometragem em etapa que não é conclusão continua recusada", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "km", type: "field_dispatch.status_change", payload: { dispatch_id: "d", status: "arrived", mileage_end: 20 } }] }, async () => ({} as never));
  assert.equal(result.rejected[0]?.error?.reason, "stage_mileage_not_supported");
});

test("serviço de despacho aplica etapa offline uma vez e reenvia após reiniciar", async () => {
  const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const id = "00000000-0000-4000-8000-000000000001";
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  let status = "accepted";
  let applied = 0;
  let stored: any;
  const repository = {
    findById: async () => ({ id, tenantId: "org", workOrderId: "os", operatorUserId: "ator", status }),
    findMobileStageReceipt: async () => stored ? { ...stored, kind: "already_applied" } : undefined,
    transitionMobileStage: async (input: any) => {
      assert.equal(input.expected.status, status);
      assert.equal(input.patch.status, "arrived");
      status = input.patch.status; applied++;
      stored = { kind: "accepted", dispatchId: id, workOrderId: "os" };
      return stored;
    },
  };
  const build = () => new FieldDispatchService(repository as never, {} as never, {} as never, undefined, undefined, undefined, {} as never, async () => false, {} as never);
  const body = { actions: [{ client_action_id: "persistente", type: "field_dispatch.status_change", payload: { dispatch_id: id, status: "arrived" } }] };
  const first = await syncMobileWorkOrderActions(actor as never, body, async () => ({} as never), { dispatches: async () => build() });
  assert.equal(first.summary.accepted, 1);
  const second = await syncMobileWorkOrderActions(actor as never, body, async () => ({} as never), { dispatches: async () => build() });
  assert.equal(second.summary.already_applied, 1);
  assert.equal(applied, 1);
});

test("serviço de despacho recusa ação de outro técnico como conflito", async () => {
  const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const id = "00000000-0000-4000-8000-000000000002";
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  let effects = 0;
  const repo = { findById: async () => ({ id, operatorUserId: "outro", status: "accepted", workOrderId: "os" }), findMobileStageReceipt: async () => undefined, transitionMobileStage: async () => { effects++; return {}; } };
  const svc = new FieldDispatchService(repo as never, {} as never, {} as never, undefined, undefined, undefined, {} as never, async () => false, {} as never);
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "alheio", type: "field_dispatch.status_change", payload: { dispatch_id: id, status: "arrived" } }] }, async () => ({} as never), { dispatches: async () => svc });
  assert.equal(result.conflicts[0]?.error?.reason, "not_assigned_to_actor");
  assert.equal(effects, 0);
});

test("entrada com permissão apenas de despacho não devolve recibo de OS após revogação", async () => {
  const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
  resetMobileWorkOrderSyncRuntimeForTests();
  const actor = { tenantId: "org", userId: "revogado", roles: ["field_technician"], permissions: ["work_orders:status", "field_dispatch:update"] };
  let calls = 0;
  const service = { setMileage: async () => { calls++; return { id: "os", createdAt: new Date(), updatedAt: new Date() }; } };
  const body = { actions: [{ client_action_id: "replay-revogado", type: "work_order.mileage", payload: { work_order_id: "os", mileage_start: 10 } }] };
  const first = await syncMobileWorkOrderActions(actor as never, body, async () => service as never);
  assert.equal(first.summary.accepted, 1);
  const revoked = { ...actor, permissions: ["field_dispatch:update"] };
  const replay = await syncMobileWorkOrderActions(revoked as never, body, async () => service as never);
  assert.equal(replay.rejected[0]?.error?.reason, "permission_required");
  assert.equal(replay.summary.already_applied, 0);
  assert.equal(calls, 1);
});

test("reenvio concorrente acha recibo mesmo se despacho avançou entre leituras", async () => {
  const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const id = "00000000-0000-4000-8000-000000000003";
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  let receiptReads = 0;
  let transitions = 0;
  const repo = {
    findById: async () => ({ id, operatorUserId: "ator", status: "in_service", workOrderId: "os" }),
    findMobileStageReceipt: async () => ++receiptReads === 1 ? undefined : { kind: "already_applied", dispatchId: id, workOrderId: "os" },
    transitionMobileStage: async () => { transitions++; throw new Error("não deve aplicar novamente"); },
  };
  const svc = new FieldDispatchService(repo as never, {} as never, {} as never, undefined, undefined, undefined, {} as never, async () => false, {} as never);
  const body = { actions: [{ client_action_id: "replay-em-corrida", type: "field_dispatch.status_change", payload: { dispatch_id: id, status: "arrived" } }] };
  const result = await syncMobileWorkOrderActions(actor as never, body, async () => ({} as never), { dispatches: async () => svc });
  assert.equal(result.summary.already_applied, 1);
  assert.equal(transitions, 0);
  assert.equal(receiptReads, 2);
});

test("etapa aceita UUID em maiúsculas e usa identidade canônica no recibo", async () => {
  const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const id = "aabbccdd-0000-4000-8000-000000000004";
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  const repo = {
    findById: async () => ({ id, operatorUserId: "ator", status: "arrived", workOrderId: "os" }),
    findMobileStageReceipt: async () => undefined,
    transitionMobileStage: async (_input: unknown, receipt: { dispatchId: string }) => {
      assert.equal(receipt.dispatchId, id);
      return { kind: "accepted", dispatchId: id, workOrderId: "os" };
    },
  };
  const svc = new FieldDispatchService(repo as never, {} as never, {} as never, undefined, undefined, undefined, {} as never, async () => false, {} as never);
  const body = { actions: [{ client_action_id: "uuid-maiusculo", type: "field_dispatch.status_change", payload: { dispatch_id: id.toUpperCase(), status: "arrived" } }] };
  const result = await syncMobileWorkOrderActions(actor as never, body, async () => ({} as never), { dispatches: async () => svc });
  assert.equal(result.summary.accepted, 1);
});


test("conclusão offline aceita km e repassa os dois valores ao serviço", async () => {
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  let captured: any;
  const deps = { dispatches: async () => ({ changeStageFromMobile: async (_actor: unknown, input: unknown) => { captured = input; return { kind: "accepted", dispatchId: "d", workOrderId: "os" }; } }) };
  const result = await syncMobileWorkOrderActions(actor as never, { actions: [{ client_action_id: "km-complete", type: "field_dispatch.status_change", payload: { dispatch_id: "d", status: "completed", mileage_start: 10, mileage_end: 52 } }] }, async () => ({} as never), deps as never);
  assert.equal(result.summary.accepted, 1);
  assert.deepEqual([captured.mileageStart, captured.mileageEnd], [10, 52]);
});

test("serviço transmite km normalizado à transação da conclusão", async () => {
  const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const id = "00000000-0000-4000-8000-000000000001";
  const actor = { tenantId: "org", userId: "ator", roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  let captured: any;
  const repo = {
    findById: async () => ({ id, tenantId: "org", workOrderId: "os", operatorUserId: "ator", status: "in_service" }),
    findMobileStageReceipt: async () => undefined,
    transitionMobileStage: async (input: unknown) => { captured = input; return { kind: "accepted", dispatchId: id, workOrderId: "os" }; },
  };
  const service = new FieldDispatchService(repo as never, {} as never, {} as never, undefined, undefined, undefined, {} as never, async () => false, {} as never);
  const result = await service.changeStageFromMobile(actor as never, { clientActionId: "act", dispatchId: id, status: "completed", fingerprint: "fp", mileageStart: "10", mileageEnd: 52 });
  assert.equal(result.kind, "accepted");
  assert.deepEqual(captured.mileage, { start: 10, end: 52 });
});
