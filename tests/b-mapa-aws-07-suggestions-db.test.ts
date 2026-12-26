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
    const service = new AddressSuggestionsService({ enabled: true, consumeCap: async () => true, client: { autocomplete: async () => ({ ResultItems: [{ Title: "Rua A", PlaceId: "x" }] }) } });
    assert.deepEqual(await service.suggest(tenantId, "Rua A"), { suggestions: [{ suggestionId: "x", label: "Rua A" }] });
    assert.deepEqual(await db.workOrder.findMany({ where: { tenant_id: tenantId } }), before);
  } finally {
    await db.workOrder.deleteMany({ where: { tenant_id: tenantId } });
    await db.tenant.deleteMany({ where: { id: tenantId } });
    await db.$disconnect();
  }
});

test("P-MAPA-3-db: conta pátios ativos reais para o teto", async () => {
  assert.ok(process.env.DATABASE_URL);
  const { RlsPrismaYardRepository } = await import("../src/modules/yard/yard-prisma.repository.js");
  const { buildAutocompleteCapConsumer } = await import("../src/modules/geo/address-suggestions.service.js");
  const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Teto", slug: `cap-${tenantId}` } });
    const branchId = await insertFilialSql(db, tenantId);
    await db.yard.createMany({ data: [
      { tenant_id: tenantId, branch_id: branchId, name: "Ativo 1", address: "Rua A", active: true },
      { tenant_id: tenantId, branch_id: branchId, name: "Ativo 2", address: "Rua B", active: true },
      { tenant_id: tenantId, branch_id: branchId, name: "Inativo", address: "Rua C", active: false },
    ] });
    const counters = new Map<string, number>();
    const redis = { command: async (_command: string, ...args: readonly string[]) => { const key = args[2]!; const n = (counters.get(key) ?? 0) + 1; counters.set(key, n); return n; } };
    const consume = buildAutocompleteCapConsumer(redis, 1, 100, () => new Date("2026-12-25T12:00:00Z"), new RlsPrismaYardRepository(db));
    assert.equal(await consume(tenantId), true);
    assert.equal(await consume(tenantId), true);
    assert.equal(await consume(tenantId), false);
  } finally {
    await db.yard.deleteMany({ where: { tenant_id: tenantId } });
    await db.branch.deleteMany({ where: { tenant_id: tenantId } });
    await db.tenant.deleteMany({ where: { id: tenantId } });
    await db.$disconnect();
  }
});
