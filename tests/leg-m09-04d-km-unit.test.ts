import assert from "node:assert/strict";
import test from "node:test";
import { PrismaWorkOrderRepository } from "../src/modules/work-orders/work-order-prisma.repository.js";

test("conclusão aciona derivação de km na mesma unidade da OS", async () => {
  const sentinel = new Error("derivação executada");
  const tx = { $queryRaw: async () => [], workOrder: { updateManyAndReturn: async () => [{ id: "os" }] }, $executeRaw: async () => { throw sentinel; } };
  const repository = new PrismaWorkOrderRepository(tx as never);
  await assert.rejects(repository.changeStatus({ tenantId: "org", workOrderId: "os", expectedStatus: "in_progress", status: "completed", actorUserId: "ator" } as never), sentinel);
});

test("pré-entrada deriva km dentro da transação depois de concluir a OS", async () => {
  const sentinel = new Error("derivação da pré-entrada executada");
  let concluded = false;
  const tx = {
    $queryRaw: async () => [],
    $executeRaw: async (_sql: TemplateStringsArray, tenantId: string, workOrderId: string) => {
      assert.equal(concluded, true);
      assert.equal(tenantId, "org");
      assert.equal(workOrderId, "os");
      throw sentinel;
    },
    towIntakeActionReceipt: { findUnique: async () => null, create: async () => ({}) },
    operationalApproval: { createManyAndReturn: async () => [], findFirst: async () => ({}) },
    workOrderEvent: { create: async ({ data }: any) => ({ ...data, id: "event", created_at: new Date() }) },
    workOrder: {
      findFirst: async () => ({ status: "in_progress", service_details: null }),
      updateManyAndReturn: async () => { concluded = true; return [{ id: "os" }]; },
    },
  };
  const client = { $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(tx) };
  const repository = new PrismaWorkOrderRepository(client as never);
  await assert.rejects(repository.runTowIntakeCompletionUnit({
    tenantId: "org", workOrderId: "os", actorUserId: "ator", clientActionId: "acao",
    payloadHash: "hash", parsed: {}, approvalRequest: { requestedByUserId: "ator", pendingReason: "teste" },
    event: { message: "concluída", metadata: {} }, assertCompletable: () => {},
  } as never), sentinel);
});

test("SQL da derivação condiciona a escrita ao km de entrega nulo", async () => {
  const { deriveTowKmOnCompletion } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
  let sql = "";
  let bindings: unknown[] = [];
  await deriveTowKmOnCompletion({ $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
    sql = parts.join("?"); bindings = values; return 1;
  } } as never, "org", "os");
  assert.deepEqual(bindings, ["org", "os"]);
  assert.match(sql, /\bUPDATE\s+work_orders\b/i);
  assert.match(sql, /\btow_km_to_delivery\s+IS\s+NULL\b/i);
});
