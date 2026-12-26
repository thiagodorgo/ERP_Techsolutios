import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { AddressSuggestionsService } from "../src/modules/geo/address-suggestions.service.js";

test("T-A02-db: sugestão não altera ordens de serviço", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  const workOrderId = randomUUID();
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Sugestão", slug: `suggest-${tenantId}` } });
    await db.workOrder.create({ data: { id: workOrderId, tenant_id: tenantId, code: `SUG-${workOrderId.slice(0, 8)}`, title: "Ordem" } });
    const before = await db.workOrder.findMany({ where: { tenant_id: tenantId } });
    const service = new AddressSuggestionsService({ enabled: true, consumeCap: async () => true, client: { autocomplete: async () => ({ ResultItems: [{ Title: "Rua A" }] }) } });
    assert.deepEqual(await service.suggest(tenantId, "Rua A"), { suggestions: ["Rua A"] });
    assert.deepEqual(await db.workOrder.findMany({ where: { tenant_id: tenantId } }), before);
  } finally {
    await db.workOrder.deleteMany({ where: { tenant_id: tenantId } });
    await db.tenant.deleteMany({ where: { id: tenantId } });
    await db.$disconnect();
  }
});
