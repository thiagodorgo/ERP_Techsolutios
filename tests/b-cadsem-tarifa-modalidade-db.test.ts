import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { PrismaTariffRepository } from "../src/modules/tariffs/tariff-prisma.repository.js";
import { TariffService } from "../src/modules/tariffs/tariff.service.js";

test("F15 tariff creation validates billing mode and persists explicit scope in Postgres", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required for this database test");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("rollback test transaction");
  const tenant = randomUUID();
  const table = randomUUID();
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenant}::uuid, ${"F15 test"}, ${`f15-${tenant}`})`;
      await setTenantRlsContext(tx, tenant);
      await tx.$executeRaw`INSERT INTO price_tables (id, tenant_id, name) VALUES (${table}::uuid, ${tenant}::uuid, ${"F15 table"})`;
      const service = new TariffService(new PrismaTariffRepository(tx));
      const actor = { tenantId: tenant, userId: randomUUID(), roles: [], permissions: [] };
      const base = { priceTableId: table, unitPrice: 10, origin: "manual", appliesToAllServices: true, validFrom: "2026-01-01" };
      await assert.rejects(service.create(actor, base), (error: any) => error.statusCode === 422 && error.reason === "billing_mode_required_on_create");
      const before = await tx.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM tariffs WHERE tenant_id = ${tenant}::uuid`;
      assert.equal(Number(before[0]!.count), 0);
      const saved = await service.create(actor, { ...base, billingMode: "DAILY" });
      const rows = await tx.$queryRaw<Array<{ billing_mode: string; applies_to_all_services: boolean }>>`SELECT billing_mode, applies_to_all_services FROM tariffs WHERE id = ${saved.id}::uuid`;
      assert.deepEqual(rows, [{ billing_mode: "DAILY", applies_to_all_services: true }]);
      await tx.$executeRaw`UPDATE tariffs SET legacy_all_services = true WHERE id = ${saved.id}::uuid`;
      await assert.rejects(service.update(actor, saved.id, { unitPrice: 15 }), (error: any) => error.statusCode === 422 && error.reason === "tariff_incomplete");
      const unchanged = await tx.$queryRaw<Array<{ unit_price: string; legacy_all_services: boolean }>>`SELECT unit_price::text, legacy_all_services FROM tariffs WHERE id = ${saved.id}::uuid`;
      assert.equal(Number(unchanged[0]?.unit_price), 10);
      assert.equal(unchanged[0]?.legacy_all_services, true);
      await service.update(actor, saved.id, { unitPrice: 15, appliesToAllServices: true });
      const converted = await tx.$queryRaw<Array<{ unit_price: string; legacy_all_services: boolean }>>`SELECT unit_price::text, legacy_all_services FROM tariffs WHERE id = ${saved.id}::uuid`;
      assert.equal(Number(converted[0]?.unit_price), 15);
      assert.equal(converted[0]?.legacy_all_services, false);
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
