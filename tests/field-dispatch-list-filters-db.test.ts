import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaFieldDispatchRepository } from "../src/modules/field-dispatch/field-dispatch-prisma.repository.js";
import type { ListFieldDispatchesInput } from "../src/modules/field-dispatch/field-dispatch.types.js";

const connection = process.env.DATABASE_URL;

test("Prisma: combina busca, grupo, prioridade e operador antes de limitar a página de despachos", {
  skip: !connection && "DATABASE_URL é necessária para executar em um PostgreSQL de teste.",
}, async () => {
  assert.ok(connection);
  const db = createPrismaClient(connection);
  const tenantId = randomUUID();
  const rollback = new Error("Reverter os registros da prova");
  try {
    await assert.rejects(withTenantRls(db, tenantId, async (tx) => {
      await tx.tenant.create({ data: { id: tenantId, slug: "dispatch-filters-" + tenantId, name: "Organização sintética" } });
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial de teste", code: "FILIAL" } });
      const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio sintético", address: "Rua de teste" } });

      async function seed(code: string, title: string, priority: string, status: string, createdAt: string) {
        const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Operador " + code, email: randomUUID() + "@example.invalid" } });
        const order = await tx.workOrder.create({ data: { tenant_id: tenantId, yard_id: yard.id, code, title, priority } });
        return tx.fieldDispatch.create({ data: {
          tenant_id: tenantId, work_order_id: order.id, operator_user_id: user.id, status, metadata: {}, created_at: new Date(createdAt),
        } });
      }

      const older = await seed("OS-001", "Remoção da Rua do Mercado", "urgent", "accepted", "2026-12-28T12:00:00Z");
      await seed("OS-002", "Remoção da Avenida Central", "medium", "assigned", "2026-12-29T12:00:00Z");
      const repository = new PrismaFieldDispatchRepository(tx);
      const input: ListFieldDispatchesInput = { tenantId, limit: 1, offset: 0, readWorkOrderFields: true, includeSummary: true };
      const first = await repository.list(input);
      assert.equal(first.total, 2);
      assert.equal(first.summary?.assigned, 2);
      assert.equal(first.summary?.urgent, 1);
      assert.notEqual(first.items[0]?.id, older.id);

      for (const query of [
        { search: "rua do mercado" },
        { priority: "urgent" },
        { group: "urgent" },
        { operatorUserId: older.operator_user_id },
      ] satisfies Partial<ListFieldDispatchesInput>[]) {
        const filtered = await repository.list({ ...input, ...query });
        assert.equal(filtered.total, 1, JSON.stringify(query));
        assert.equal(filtered.items[0]?.id, older.id);
        assert.equal(filtered.items[0]?.workOrder?.priority, "urgent");
      }
      const empty = await repository.list({ ...input, search: "Mercado", status: "accepted", group: "completed" });
      assert.deepEqual(empty.items, []);
      assert.equal(empty.total, 0);
      assert.equal(empty.summary?.assigned, 1);
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
