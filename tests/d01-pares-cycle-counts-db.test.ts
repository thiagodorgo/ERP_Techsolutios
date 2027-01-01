import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaCycleCountRepository } from "../src/modules/inventory/cycle-count-prisma.repository.js";
import { toCycleCountListDto } from "../src/modules/inventory/cycle-count.dto.js";
import { adaptCycleCountsResponse } from "../frontend/src/modules/inventory/cycle-counts.adapter.js";

test("T-PARES-DB-01: Prisma filtra ABC antes da página e devolve progresso do resumo", {
  skip: process.env.DATABASE_URL ? false : "Exige Postgres migrado na janela do integrador.",
}, async () => {
  const client = createPrismaClient(process.env.DATABASE_URL!);
  const rollback = new Error("rollback da fixture");
  try {
    await assert.rejects(client.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({ data: { name: "Contrato de contagens", slug: `pares-${randomUUID()}` } });
      const sessions = [];
      for (const [index, abcClass] of ["A", "A", "B"].entries()) {
        const items = await Promise.all(["1", "2"].map((suffix) => tx.inventoryItem.create({
          data: { tenant_id: tenant.id, sku: `${index}-${suffix}`, name: `Item ${index}-${suffix}`, unit: "un" },
        })));
        sessions.push(await tx.cycleCount.create({ data: {
          tenant_id: tenant.id, abc_class: abcClass, created_at: new Date(Date.UTC(2026, 11, index + 1)),
          entries: { create: items.map((item, itemIndex) => ({
            tenant_id: tenant.id, item_id: item.id, system_quantity: 5,
            counted_quantity: itemIndex === 0 ? 0 : null,
          })) },
        } }));
      }
      const repository = new PrismaCycleCountRepository(tx);
      const result = await repository.listSessions({ tenantId: tenant.id, abcClass: "A", limit: 1, offset: 1 });
      assert.equal(result.total, 2);
      assert.deepEqual(result.items.map(({ id }) => id), [sessions[0].id]);
      const [row] = adaptCycleCountsResponse(toCycleCountListDto(result)).items;
      assert.equal(row.totalCount, 2);
      assert.equal(row.countedCount, 1);
      assert.deepEqual(row.entries, []);
      const empty = await repository.listSessions({ tenantId: tenant.id, abcClass: "C", limit: 1, offset: 0 });
      assert.equal(empty.total, 0);
      assert.deepEqual(empty.items, []);
      throw rollback;
    }, { timeout: 20_000 }), (error) => error === rollback);
  } finally {
    await client.$disconnect();
  }
});
