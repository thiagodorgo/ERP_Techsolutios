import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { FinancialYardStampPrismaRepository } from "../src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.js";

const connectionString = process.env.DATABASE_URL?.trim();

test("T-CB-F2-LOTES pagina lotes aplicados por organização com total e desempate estáveis", async () => {
  assert.ok(connectionString, "Defina DATABASE_URL (PostgreSQL migrado).");
  const db = createPrismaClient(connectionString);
  const repository = new FinancialYardStampPrismaRepository(db);
  const tenantIds: string[] = [];
  const createTenant = async () => {
    const slug = `carimbo-lotes-${randomUUID()}`;
    const { id } = await db.tenant.create({ data: { name: slug, slug, modules: ["finance"] } });
    tenantIds.push(id);
    return id;
  };

  try {
    const tenantId = await createTenant();
    const otherTenantId = await createTenant();
    const appliedAt = new Date("2026-12-20T11:00:00.000Z");
    const older = new Date("2026-12-19T11:00:00.000Z");
    const newer = new Date("2026-12-21T11:00:00.000Z");
    const [firstId, secondId] = [randomUUID(), randomUUID()].sort();
    const newestId = randomUUID();
    const otherIds = Array.from({ length: 101 }, () => randomUUID()).sort();

    await withTenantRls(db, tenantId, (tx) => tx.financialYardStampBatch.createMany({
      data: [
        { tenant_id: tenantId, id: secondId, mode: "manual", status: "applied", created_at: appliedAt, applied_at: appliedAt },
        { tenant_id: tenantId, id: firstId, mode: "certain", status: "applied", created_at: appliedAt, applied_at: appliedAt },
        { tenant_id: tenantId, id: newestId, mode: "manual", status: "applied", created_at: older, applied_at: newer },
        { tenant_id: tenantId, mode: "certain", status: "draft", created_at: newer },
        { tenant_id: tenantId, mode: "manual", status: "undone", created_at: older, applied_at: newer, undone_at: new Date("2026-12-22T11:00:00.000Z") },
      ],
    }));
    await withTenantRls(db, otherTenantId, (tx) => tx.financialYardStampBatch.createMany({
      data: otherIds.map((id) => ({ tenant_id: otherTenantId, id, mode: "certain", status: "applied", created_at: older, applied_at: newer })),
    }));

    const first = await repository.listAppliedBatches(tenantId, { offset: 0, limit: 2 });
    assert.deepEqual(first, {
      total: 3,
      items: [
        { id: newestId, mode: "manual", appliedAt: newer },
        { id: firstId, mode: "certain", appliedAt },
      ],
    });

    const second = await repository.listAppliedBatches(tenantId, { offset: 2, limit: 2 });
    assert.deepEqual(second, {
      total: 3,
      items: [{ id: secondId, mode: "manual", appliedAt }],
    });
    assert.deepEqual(await repository.listAppliedBatches(tenantId, { offset: 4, limit: 2 }), {
      total: 3,
      items: [],
    });

    const capped = await repository.listAppliedBatches(otherTenantId, { offset: 0, limit: 1_000 });
    assert.equal(capped.total, 101);
    assert.deepEqual(capped.items.map(({ id }) => id), otherIds.slice(0, 100));
    const last = await repository.listAppliedBatches(otherTenantId, { offset: 100, limit: 100 });
    assert.deepEqual(last, {
      total: 101,
      items: [{ id: otherIds[100], mode: "certain", appliedAt: newer }],
    });
  } finally {
    try {
      for (const tenantId of tenantIds) {
        await withTenantRls(db, tenantId, async (tx) => {
          await tx.financialYardStampBatch.deleteMany({ where: { tenant_id: tenantId } });
          await tx.tenant.delete({ where: { id: tenantId } });
        });
      }
    } finally {
      await db.$disconnect();
    }
  }
});
