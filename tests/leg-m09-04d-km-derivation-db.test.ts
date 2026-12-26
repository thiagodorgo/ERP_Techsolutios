import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { RlsPrismaWorkOrderRepository } from "../src/modules/work-orders/work-order-prisma.repository.js";

test("T-29 e T-30: conclusão deriva km apenas para remoção válida e preserva valor anterior", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const tenant = await db.tenant.create({ data: { name: "Teste km", slug: `km-${suffix}` } });
    tenantId = tenant.id;
    const repo = new RlsPrismaWorkOrderRepository(db);
    const cases = [
      { start: 10, end: 52, old: null, removal: true, expected: "42" },
      { start: null, end: 52, old: null, removal: true, expected: null },
      { start: 52, end: 10, old: null, removal: true, expected: null },
      { start: 10, end: 52, old: 7, removal: true, expected: "7" },
      { start: 10, end: 52, old: null, removal: false, expected: null },
    ];
    for (const [index, sample] of cases.entries()) {
      const os = await db.workOrder.create({ data: { tenant_id: tenantId, code: `KM-${suffix}-${index}`, title: "Teste", status: "in_progress", removal_requested_at: sample.removal ? new Date() : null, mileage_start: sample.start, mileage_end: sample.end, tow_km_to_delivery: sample.old } });
      await repo.changeStatus({ tenantId, workOrderId: os.id, expectedStatus: "in_progress", status: "completed" } as never);
      const saved = await db.workOrder.findUniqueOrThrow({ where: { id: os.id } });
      assert.equal(saved.status, "completed");
      assert.equal(saved.tow_km_to_delivery?.toString() ?? null, sample.expected);
    }
  } finally {
    if (tenantId) {
      await db.workOrder.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.delete({ where: { id: tenantId } });
    }
    await db.$disconnect();
  }
});
