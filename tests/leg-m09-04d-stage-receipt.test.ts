import assert from "node:assert/strict";
import test from "node:test";
import { withMobileStageReceipt } from "../src/modules/field-dispatch/mobile-stage-receipt.js";

test("recibo da etapa é persistido na mesma unidade e reenvio não repete efeito", async () => {
  let receipt: any;
  let effects = 0;
  const tx = { mobileActionReceipt: {
    createMany: async ({ data }: any) => { if (receipt) return { count: 0 }; receipt = { ...data }; return { count: 1 }; },
    findUnique: async () => receipt,
    update: async ({ data }: any) => { Object.assign(receipt, data); return receipt; },
  } };
  const input = { tenantId: "org", actorUserId: "ator", clientActionId: "acao", fingerprint: "pedido", dispatchId: "despacho" };
  const effect = async () => { effects++; return { dispatchId: "despacho", workOrderId: "os" }; };
  assert.deepEqual(await withMobileStageReceipt(tx as never, input, effect), { kind: "accepted", dispatchId: "despacho", workOrderId: "os" });
  assert.deepEqual(await withMobileStageReceipt(tx as never, input, effect), { kind: "already_applied", dispatchId: "despacho", workOrderId: "os" });
  assert.equal(effects, 1);
  await assert.rejects(withMobileStageReceipt(tx as never, { ...input, actorUserId: "outro" }, effect), (error: unknown) => (error as {reason?: string}).reason === "idempotency_payload_mismatch");
  assert.equal(effects, 1);
});

test("transação do repositório aplica etapa e recibo juntos, e replay sobrevive a nova instância", async () => {
  const { RlsPrismaFieldDispatchRepository } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
  let state: any = { receipt: undefined, status: "accepted", events: 0 };
  let failReceiptUpdate = true;
  const client = { $transaction: async (work: any) => {
    const draft = structuredClone(state);
    const tx = {
      $executeRaw: async () => 1, $queryRaw: async () => [],
      mobileActionReceipt: {
        createMany: async ({ data }: any) => {
          assert.ok(["processed", "failed", "conflict"].includes(data.status));
          if (draft.receipt) return { count: 0 };
          draft.receipt = { ...data }; return { count: 1 };
        },
        findUnique: async () => draft.receipt,
        update: async ({ data }: any) => {
          if (failReceiptUpdate) throw new Error("receipt_write_failed");
          Object.assign(draft.receipt, data); return draft.receipt;
        },
      },
      authorityRemovalRequest: { findFirst: async () => null },
      fieldDispatch: {
        findFirst: async () => ({ id: "despacho", work_order_id: "os", status: draft.status, operator_user_id: "ator" }),
        updateManyAndReturn: async ({ where, data }: any) => {
          if (where.status !== draft.status) return [];
          draft.status = data.status;
          return [{ id: "despacho", tenant_id: "org", work_order_id: "os", operator_user_id: "ator", status: draft.status, metadata: {}, created_at: new Date(), updated_at: new Date() }];
        },
      },
      fieldDispatchEvent: { create: async ({ data }: any) => { draft.events++; return { id: "evento", ...data, created_at: new Date() }; } },
    };
    const result = await work(tx);
    state = draft;
    return result;
  } };
  const input: any = { tenantId: "org", dispatchId: "despacho", expected: { status: "accepted", operatorUserId: "ator" }, patch: { kind: "status", status: "arrived", actorUserId: "ator" }, event: { eventType: "field_dispatch_status_changed", message: "chegou" } };
  const receipt = { tenantId: "org", actorUserId: "ator", clientActionId: "acao", fingerprint: "pedido", dispatchId: "despacho" };
  const repo = new RlsPrismaFieldDispatchRepository(client as never);
  await assert.rejects(repo.transitionMobileStage(input, receipt, "os"), /receipt_write_failed/);
  assert.deepEqual(state, { receipt: undefined, status: "accepted", events: 0 });
  failReceiptUpdate = false;
  assert.equal((await repo.transitionMobileStage(input, receipt, "os")).kind, "accepted");
  assert.equal(state.status, "arrived");
  assert.equal(state.events, 1);
  const restarted = new RlsPrismaFieldDispatchRepository(client as never);
  assert.equal((await restarted.transitionMobileStage(input, receipt, "os")).kind, "already_applied");
  assert.equal(state.events, 1);
  await assert.rejects(restarted.transitionMobileStage(input, { ...receipt, actorUserId: "outra-pessoa" }, "os"), (error: unknown) => (error as {reason?: string}).reason === "idempotency_payload_mismatch");
  assert.equal(state.events, 1);
});

test("etapa offline concluída chama derivação de km na mesma transação", async () => {
  const { RlsPrismaFieldDispatchRepository } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
  const sentinel = new Error("derivação offline executada");
  let eventWritten = false;
  const client = { $transaction: async (work: any) => work({
    $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql.join("?").includes("UPDATE work_orders")) {
        assert.equal(eventWritten, true);
        assert.deepEqual(values, ["org", "os"]);
        throw sentinel;
      }
      return 1;
    },
    $queryRaw: async () => [],
    mobileActionReceipt: { createMany: async () => ({ count: 1 }), update: async () => ({}) },
    authorityRemovalRequest: { findFirst: async () => null },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os", status: "in_service", operator_user_id: "ator" }),
      updateManyAndReturn: async () => [{ id: "despacho", tenant_id: "org", work_order_id: "os", operator_user_id: "ator", status: "completed", metadata: {}, created_at: new Date(), updated_at: new Date() }],
    },
    fieldDispatchEvent: { create: async ({ data }: any) => { eventWritten = true; return { id: "evento", ...data, created_at: new Date() }; } },
  }) };
  const input: any = { tenantId: "org", dispatchId: "despacho", expected: { status: "in_service", operatorUserId: "ator" }, patch: { kind: "status", status: "completed", actorUserId: "ator" }, event: { eventType: "field_dispatch_status_changed", message: "entregue" } };
  const receipt = { tenantId: "org", actorUserId: "ator", clientActionId: "acao", fingerprint: "pedido", dispatchId: "despacho" };
  await assert.rejects(new RlsPrismaFieldDispatchRepository(client as never).transitionMobileStage(input, receipt, "os"), sentinel);
});

test("km da conclusão offline é gravado com origem app antes da derivação na transação", async () => {
  const { RlsPrismaFieldDispatchRepository } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
  const stop = new Error("derivação após km");
  const effects: string[] = [];
  const client = { $transaction: async (work: any) => work({
    $executeRaw: async (sql: TemplateStringsArray) => {
      if (sql.join("?").includes("UPDATE work_orders")) { effects.push("derivação"); throw stop; }
      return 1;
    },
    $queryRaw: async () => [],
    mobileActionReceipt: { createMany: async () => ({ count: 1 }), update: async () => ({}) },
    authorityRemovalRequest: { findFirst: async () => null },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os", status: "in_service", operator_user_id: "ator" }),
      updateManyAndReturn: async () => [{ id: "despacho", tenant_id: "org", work_order_id: "os", operator_user_id: "ator", status: "completed", metadata: {}, created_at: new Date(), updated_at: new Date() }],
    },
    fieldDispatchEvent: { create: async ({ data }: any) => ({ id: "evento", ...data, created_at: new Date() }) },
    workOrder: { findFirst: async () => ({ mileage_start: null, mileage_end: null }), updateManyAndReturn: async ({ where, data }: any) => {
      assert.deepEqual(where, { tenant_id: "org", id: "os" });
      assert.equal(data.mileage_start, 10); assert.equal(data.mileage_end, 52); assert.equal(data.mileage_source, "app");
      effects.push("km"); return [{ mileage_start: 10, mileage_end: 52 }];
    } },
    workOrderEvent: { create: async ({ data }: any) => { assert.equal(data.event_type, "work_order_mileage_updated"); effects.push("evento"); return {}; } },
  }) };
  const input: any = { tenantId: "org", dispatchId: "despacho", expected: { status: "in_service", operatorUserId: "ator" }, patch: { kind: "status", status: "completed", actorUserId: "ator" }, event: { eventType: "field_dispatch_status_changed", message: "entregue" }, mileage: { start: 10, end: 52 } };
  const receipt = { tenantId: "org", actorUserId: "ator", clientActionId: "acao", fingerprint: "pedido", dispatchId: "despacho" };
  await assert.rejects(new RlsPrismaFieldDispatchRepository(client as never).transitionMobileStage(input, receipt, "os"), stop);
  assert.deepEqual(effects, ["km", "evento", "derivação"]);
});


test("km inconsistente não impede entrega nem substitui valores existentes", async () => {
  const { RlsPrismaFieldDispatchRepository } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
  let writes = 0;
  const client = { $transaction: async (work: any) => work({
    $executeRaw: async (sql: TemplateStringsArray) => { if (sql.join("?").includes("UPDATE work_orders")) writes++; return 1; },
    $queryRaw: async () => [],
    mobileActionReceipt: { createMany: async () => ({ count: 1 }), update: async () => ({}) },
    authorityRemovalRequest: { findFirst: async () => null },
    fieldDispatch: {
      findFirst: async () => ({ id: "despacho", work_order_id: "os", status: "in_service", operator_user_id: "ator" }),
      updateManyAndReturn: async () => [{ id: "despacho", tenant_id: "org", work_order_id: "os", operator_user_id: "ator", status: "completed", metadata: {}, created_at: new Date(), updated_at: new Date() }],
    },
    fieldDispatchEvent: { create: async ({ data }: any) => ({ id: "evento", ...data, created_at: new Date() }) },
    workOrder: {
      findFirst: async () => ({ mileage_start: 100, mileage_end: null }),
      updateManyAndReturn: async () => { writes++; return [{ mileage_start: 100, mileage_end: 50 }]; },
    },
    workOrderEvent: { create: async () => { writes++; return {}; } },
  }) };
  const input: any = { tenantId: "org", dispatchId: "despacho", expected: { status: "in_service", operatorUserId: "ator" }, patch: { kind: "status", status: "completed", actorUserId: "ator" }, event: { eventType: "field_dispatch_status_changed", message: "entregue" }, mileage: { end: 50 } };
  const receipt = { tenantId: "org", actorUserId: "ator", clientActionId: "acao", fingerprint: "pedido", dispatchId: "despacho" };
  const result = await new RlsPrismaFieldDispatchRepository(client as never).transitionMobileStage(input, receipt, "os");
  assert.equal(result.kind, "accepted");
  assert.equal(writes, 0);
});

test("falha no evento de km reverte etapa, recibo e valores da OS", async () => {
  const { RlsPrismaFieldDispatchRepository } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
  let state: any = { status: "in_service", start: null, end: null, receipt: false, events: 0 };
  const client = { $transaction: async (work: any) => {
    const draft = structuredClone(state);
    const tx = {
      $executeRaw: async () => 1, $queryRaw: async () => [],
      mobileActionReceipt: { createMany: async () => { draft.receipt = true; return { count: 1 }; }, update: async () => ({}) },
      authorityRemovalRequest: { findFirst: async () => null },
      fieldDispatch: {
        findFirst: async () => ({ id: "despacho", work_order_id: "os", status: draft.status, operator_user_id: "ator" }),
        updateManyAndReturn: async () => { draft.status = "completed"; return [{ id: "despacho", tenant_id: "org", work_order_id: "os", operator_user_id: "ator", status: draft.status, metadata: {}, created_at: new Date(), updated_at: new Date() }]; },
      },
      fieldDispatchEvent: { create: async ({ data }: any) => { draft.events++; return { id: "evento", ...data, created_at: new Date() }; } },
      workOrder: {
        findFirst: async () => ({ mileage_start: draft.start, mileage_end: draft.end }),
        updateManyAndReturn: async ({ data }: any) => { draft.start = data.mileage_start; draft.end = data.mileage_end; return [{ mileage_start: draft.start, mileage_end: draft.end }]; },
      },
      workOrderEvent: { create: async () => { throw new Error("falha_evento_km"); } },
    };
    const result = await work(tx);
    state = draft;
    return result;
  } };
  const input: any = { tenantId: "org", dispatchId: "despacho", expected: { status: "in_service", operatorUserId: "ator" }, patch: { kind: "status", status: "completed", actorUserId: "ator" }, event: { eventType: "field_dispatch_status_changed", message: "entregue" }, mileage: { start: 10, end: 52 } };
  const receipt = { tenantId: "org", actorUserId: "ator", clientActionId: "acao", fingerprint: "pedido", dispatchId: "despacho" };
  await assert.rejects(new RlsPrismaFieldDispatchRepository(client as never).transitionMobileStage(input, receipt, "os"), /falha_evento_km/);
  assert.deepEqual(state, { status: "in_service", start: null, end: null, receipt: false, events: 0 });
});
