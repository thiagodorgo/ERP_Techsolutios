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
