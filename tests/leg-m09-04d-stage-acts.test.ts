import assert from "node:assert/strict";
import test from "node:test";
import { RlsPrismaFieldDispatchRepository, PrismaFieldDispatchRepository } from "../src/modules/field-dispatch/field-dispatch-prisma.repository.js";

test("etapa não avança quando o chamado vinculado está cancelado", async () => {
  await assertCancelledCallRollsBack("accepted", "arrived");
});

test("etapas não são recusadas quando não existe chamado cancelado", async () => {
  let escreveu = false;
  const tx = {
    $queryRaw: async () => [],
    authorityRemovalRequest: { findFirst: async () => null },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os" }),
      updateManyAndReturn: async () => { escreveu = true; return []; },
    },
  };
  const repo = new PrismaFieldDispatchRepository(tx as never);
  const resultado = await repo.transitionWithEvent({
    tenantId: "org", dispatchId: "despacho", expected: { status: "accepted", operatorUserId: "ator" },
    patch: { kind: "status", status: "arrived", actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "chegada" },
  } as never);
  assert.equal(escreveu, true);
  assert.deepEqual(resultado, { kind: "conflict" });
});

test("etapas sem despacho correspondente não procuram chamado", async () => {
  let procurou = false;
  const tx = {
    authorityRemovalRequest: { findFirst: async () => { procurou = true; return null; } },
    fieldDispatch: { findFirst: async () => null, updateManyAndReturn: async () => [] },
  };
  const repo = new PrismaFieldDispatchRepository(tx as never);
  const resultado = await repo.transitionWithEvent({
    tenantId: "org", dispatchId: "ausente", expected: { status: "accepted", operatorUserId: "ator" },
    patch: { kind: "status", status: "arrived", actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "chegada" },
  } as never);
  assert.deepEqual(resultado, { kind: "not_found" });
  assert.equal(procurou, false);
});

test("cancelamento do chamado impede também conclusão do despacho", async () => {
  await assertCancelledCallRollsBack("in_service", "completed");
});

test("início de atendimento é recusado para chamado cancelado", async () => {
  await assertCancelledCallRollsBack("arrived", "in_service");
});

test("validação de etapa sem alteração não grava despacho nem evento", async () => {
  let escritas = 0;
  const tx = {
    $queryRaw: async () => [],
    authorityRemovalRequest: { findFirst: async () => null },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os", status: "arrived", operator_user_id: "ator" }),
      updateManyAndReturn: async () => { escritas++; return []; },
    },
  };
  const repo = new PrismaFieldDispatchRepository(tx as never);
  const result = await repo.transitionWithEvent({
    tenantId: "org", dispatchId: "despacho", expected: { status: "arrived", operatorUserId: "ator" },
    patch: { kind: "status", status: "arrived", actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "chegada" },
    validateOnly: true,
  } as never);
  assert.equal(escritas, 0);
  assert.equal(result.kind, "noop");
});

test("etapa sem alteração também é recusada quando o chamado foi cancelado", async () => {
  let escritas = 0;
  const tx = {
    $queryRaw: async () => [],
    authorityRemovalRequest: { findFirst: async () => ({ id: "chamado" }) },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os", status: "arrived", operator_user_id: "ator" }),
      updateManyAndReturn: async () => { escritas++; return []; },
    },
  };
  const repo = new PrismaFieldDispatchRepository(tx as never);
  await assert.rejects(repo.transitionWithEvent({
    tenantId: "org", dispatchId: "despacho", expected: { status: "arrived", operatorUserId: "ator" },
    patch: { kind: "status", status: "arrived", actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "chegada" }, validateOnly: true,
  } as never), (error: unknown) => (error as { reason?: string }).reason === "call_cancelled");
  assert.equal(escritas, 0);
});

test("decisão do técnico trata resultado noop como estado alterado", async () => {
  const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const repository = { findById: async () => ({ id: "despacho", workOrderId: "os", operatorUserId: "ator", status: "assigned" }), transitionWithEvent: async () => ({ kind: "noop" }) };
  const service = new FieldDispatchService(repository as never, { getForRead: async () => ({}) } as never, {} as never, undefined, undefined, undefined, {} as never, async () => false, {} as never);
  const outcome = await service.decideAsTechnician({ tenantId: "org", userId: "ator" } as never, { dispatchId: "despacho", expectedStatus: "assigned", nextStatus: "accepted", message: "aceito", eventMetadata: {} });
  assert.deepEqual(outcome, { kind: "changed" });
});

test("noop do aceite só vale quando o despacho relido guarda o aceite do próprio técnico", async () => {
  const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const before = { id: "despacho", workOrderId: "os", operatorUserId: "ator", status: "assigned" };
  const recorded = { ...before, status: "accepted", operatorAssignedAt: new Date(1000), acceptedAt: new Date(2000) };
  const run = async (reread: object) => {
    let reads = 0;
    const repository = { findById: async () => (reads++ === 0 ? before : reread), transitionWithEvent: async () => ({ kind: "noop" }) };
    const service = new FieldDispatchService(repository as never, { getForRead: async () => ({}) } as never, {} as never, undefined, undefined, undefined, {} as never, async () => false, {} as never);
    const sync = await service.decideAsTechnician({ tenantId: "org", userId: "ator" } as never, { dispatchId: "despacho", expectedStatus: "assigned", nextStatus: "accepted", message: "aceito", eventMetadata: {} });
    reads = 0;
    // A porta REST passa pelo mesmo noop; o escopo de leitura fica fora deste ensaio.
    (service as unknown as { get: () => Promise<object> }).get = async () => before;
    (service as unknown as { getForRead: () => Promise<object> }).getForRead = async () => before;
    (service as unknown as { assertDispatchMutationScope: () => void }).assertDispatchMutationScope = () => {};
    reads = 1;
    const rest = await service.changeStatusOrNoop({ tenantId: "org", userId: "ator", roles: [], permissions: [] } as never, "despacho", { status: "accepted" })
      .then((value) => value, (error: { reason?: string }) => error.reason);
    return { sync, rest };
  };
  for (const status of ["accepted", "on_route", "arrived", "in_service"]) {
    const dispatch = { ...recorded, status };
    assert.deepEqual(await run(dispatch), { sync: { kind: "applied", changed: false, dispatch }, rest: { dispatch, changed: false } }, status);
  }
  for (const other of [before, { ...recorded, status: "cancelled" }, { ...recorded, operatorUserId: "outro" }, { ...recorded, acceptedAt: new Date(500) }]) {
    assert.deepEqual(await run(other), { sync: { kind: "changed" }, rest: "dispatch_changed_concurrently" });
  }
});

// Exercise the transaction owner: a successful CAS/event is provisional until the
// work-order lock validates the linked call. An empty CAS result never reaches it.
async function assertCancelledCallRollsBack(from: string, to: string): Promise<void> {
  let escritas = 0;
  let eventos = 0;
  let cancelled = true;
  const steps: string[] = [];
  const row = { id: "despacho", tenant_id: "org", work_order_id: "os", operator_user_id: "ator",
    status: to, created_at: new Date(), updated_at: new Date(), metadata: {} };
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => { steps.push("lock"); return []; },
    authorityRemovalRequest: { findFirst: async () => { steps.push("call"); return cancelled ? { id: "chamado" } : null; } },
    fieldDispatch: { updateManyAndReturn: async () => { steps.push("dispatch"); escritas++; return [row]; } },
    fieldDispatchEvent: { create: async ({ data }: any) => { steps.push("event"); eventos++; return { ...data, id: "evento", created_at: new Date() }; } },
  };
  const client = { $transaction: async (run: (unit: typeof tx) => Promise<unknown>) => {
    const before = { escritas, eventos };
    try { return await run(tx); }
    catch (error) { escritas = before.escritas; eventos = before.eventos; throw error; }
  } };
  const repo = new RlsPrismaFieldDispatchRepository(client as never);
  const run = () => repo.transitionWithEvent({ tenantId: "org", dispatchId: "despacho",
    expected: { status: from, operatorUserId: "ator" },
    patch: { kind: "status", status: to, actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "etapa" },
  } as never);
  await assert.rejects(run, (error: any) => error.reason === "call_cancelled");
  assert.equal(escritas, 0, "nenhuma escrita confirmada na recusa");
  assert.equal(eventos, 0, "evento também desfeito");
  assert.deepEqual(steps, ["dispatch", "event", "lock", "call"]);
  cancelled = false;
  steps.length = 0;
  assert.equal((await run()).kind, "ok", "controle positivo usa a mesma porta");
  assert.equal(escritas, 1);
  assert.equal(eventos, 1);
  assert.deepEqual(steps, ["dispatch", "event", "lock", "call"]);
}
