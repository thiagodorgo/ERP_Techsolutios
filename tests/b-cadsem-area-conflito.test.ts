import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { toYardAreaListDto } from "../src/modules/yard/yard.dto.js";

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

test("F16 destaca áreas de topo duplicadas para acerto", () => {
  const now = new Date();
  const base = { tenantId: randomUUID(), yardId: randomUUID(), kind: "AREA" as const, covered: false, vehicleClass: "ANY" as const, createdAt: now, updatedAt: now };
  const items = toYardAreaListDto([
    { ...base, id: randomUUID(), name: "Repetida" },
    { ...base, id: randomUUID(), name: "Repetida" },
    { ...base, id: randomUUID(), name: "Única" },
    { ...base, id: randomUUID(), parentId: randomUUID(), name: "Repetida" },
  ]).items;
  assert.deepEqual(items.map((item: any) => item.duplicateTopName), [true, true, false, false]);
});
