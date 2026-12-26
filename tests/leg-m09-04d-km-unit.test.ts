import assert from "node:assert/strict";
import test from "node:test";
import { PrismaWorkOrderRepository } from "../src/modules/work-orders/work-order-prisma.repository.js";

test("conclusão aciona derivação de km na mesma unidade da OS", async () => {
  const sentinel = new Error("derivação executada");
  const tx = { workOrder: { updateManyAndReturn: async () => [{ id: "os" }] }, $executeRaw: async () => { throw sentinel; } };
  const repository = new PrismaWorkOrderRepository(tx as never);
  await assert.rejects(repository.changeStatus({ tenantId: "org", workOrderId: "os", expectedStatus: "in_progress", status: "completed", actorUserId: "ator" } as never), sentinel);
});
