import assert from "node:assert/strict";
import test from "node:test";
import { PrismaFieldDispatchRepository } from "../src/modules/field-dispatch/field-dispatch-prisma.repository.js";

test("etapa não avança quando o chamado vinculado está cancelado", async () => {
  let escritas = 0;
  const tx = {
    $queryRaw: async () => [],
    authorityRemovalRequest: { findFirst: async () => ({ id: "chamado" }) },
    fieldDispatch: { findFirst: async () => ({ id: "despacho", work_order_id: "os" }), updateManyAndReturn: async () => { escritas++; return []; } },
  };
  const repo = new PrismaFieldDispatchRepository(tx as never);
  await assert.rejects(repo.transitionWithEvent({
    tenantId: "org", dispatchId: "despacho", expected: { status: "accepted", operatorUserId: "ator" },
    patch: { kind: "status", status: "arrived", actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "chegada" },
  } as never), (error: unknown) => (error as { reason?: string }).reason === "call_cancelled");
  assert.equal(escritas, 0);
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
  let escreveu = false;
  const tx = {
    $queryRaw: async () => [],
    authorityRemovalRequest: { findFirst: async () => ({ id: "chamado" }) },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os" }),
      updateManyAndReturn: async () => { escreveu = true; return []; },
    },
  };
  const repo = new PrismaFieldDispatchRepository(tx as never);
  await assert.rejects(repo.transitionWithEvent({
    tenantId: "org", dispatchId: "despacho", expected: { status: "in_service", operatorUserId: "ator" },
    patch: { kind: "status", status: "completed", actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "entrega" },
  } as never), (error: unknown) => (error as { reason?: string }).reason === "call_cancelled");
  assert.equal(escreveu, false);
});

test("início de atendimento é recusado para chamado cancelado", async () => {
  let escreveu = false;
  const tx = {
    $queryRaw: async () => [],
    authorityRemovalRequest: { findFirst: async () => ({ id: "chamado" }) },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os" }),
      updateManyAndReturn: async () => { escreveu = true; return []; },
    },
  };
  const repo = new PrismaFieldDispatchRepository(tx as never);
  await assert.rejects(repo.transitionWithEvent({
    tenantId: "org", dispatchId: "despacho", expected: { status: "arrived", operatorUserId: "ator" },
    patch: { kind: "status", status: "in_service", actorUserId: "ator" },
    event: { eventType: "field_dispatch_status_changed", message: "atendimento" },
  } as never), (error: unknown) => (error as { reason?: string }).reason === "call_cancelled");
  assert.equal(escreveu, false);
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
