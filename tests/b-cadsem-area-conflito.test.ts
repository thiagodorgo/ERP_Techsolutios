import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";

test("F16 traduz conflito do índice parcial informado pelo adaptador", async () => {
  const tx = {
    $executeRaw: async () => 1,
    yardArea: { create: async () => { throw { code: "P2002", meta: { driverAdapterError: { cause: { constraint: { index: "yard_areas_parent_name_unique" } } } } }; } },
  };
  const client = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new RlsPrismaYardRepository(client as never);
  await assert.rejects(
    () => repository.createArea({ tenantId: randomUUID(), yardId: randomUUID(), kind: "AREA", name: "Topo" }),
    (error: any) => error.statusCode === 409 && error.reason === "duplicate_area",
  );
});
