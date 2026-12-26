import assert from "node:assert/strict";
import test from "node:test";
import { PrismaWorkOrderRepository } from "../src/modules/work-orders/work-order-prisma.repository.js";

test("cancelamento atualiza apenas chamados vinculados da organização na unidade da OS", async () => {
  const chamadas: unknown[] = [];
  const interrupcao = new Error("interrompido no chamado");
  const tx = {
    $queryRaw: async () => [],
    workOrder: {
      findFirst: async () => ({ status: "assigned" }),
      updateManyAndReturn: async () => [{ id: "os" }],
    },
    workOrderEvent: { create: async () => { throw new Error("evento antes do chamado"); } },
    authorityRemovalRequest: { updateMany: async (args: unknown) => { chamadas.push(args); throw interrupcao; } },
  };
  const repo = new PrismaWorkOrderRepository(tx as never);
  await assert.rejects(repo.cancelWithFinancialDecision({
    tenantId: "org", workOrderId: "os", actorUserId: "ator", decision: "keep",
    cancellationReason: "motivo", assertCancellable: () => {}, event: { message: "cancelada", metadata: {} },
  } as never), interrupcao);
  assert.deepEqual(chamadas, [{ where: { tenant_id: "org", work_order_id: "os", status: { not: "CANCELLED" } }, data: { status: "CANCELLED" } }]);
});

// A atualização do chamado deve pertencer à mesma unidade de cancelamento da OS.
// A falha durante a atualização deve interromper a unidade antes do evento.

test("OS inexistente não atualiza chamado", async () => {
  let chamadas = 0;
  const tx = {
    $queryRaw: async () => [],
    workOrder: { findFirst: async () => null },
    authorityRemovalRequest: { updateMany: async () => { chamadas += 1; } },
  };
  const repo = new PrismaWorkOrderRepository(tx as never);
  const resultado = await repo.cancelWithFinancialDecision({ tenantId: "org", workOrderId: "ausente" } as never);
  assert.equal(resultado, undefined);
  assert.equal(chamadas, 0);
});
