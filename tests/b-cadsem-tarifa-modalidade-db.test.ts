import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { buildPrismaTariffService } from "../src/modules/tariffs/tariff.service.js";

test("F15 tariff creation validates billing mode and persists explicit scope in Postgres", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required for this database test");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenant = randomUUID();
  const table = randomUUID();
  try {
    const userId = randomUUID();
    await db.tenant.create({ data: { id: tenant, name: "F15 test", slug: `f15-${tenant}` } });
    const inTenant = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(db, tenant, work);
    await inTenant(async (tx) => {
      await tx.user.create({ data: { id: userId, tenant_id: tenant, email: `f15-${userId}@example.test`, name: "F15", status: "active" } });
      await tx.priceTable.create({ data: { id: table, tenant_id: tenant, name: "F15 table" } });
      await tx.userAccessScope.create({ data: { tenant_id: tenant, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId } });
    });
    const service = buildPrismaTariffService(db);
    const actor = { tenantId: tenant, userId, roles: [], permissions: [] };
    const base = { priceTableId: table, unitPrice: 10, origin: "manual", appliesToAllServices: true, validFrom: "2026-01-01" };
    await assert.rejects(service.create(actor, base), (error: any) => error.statusCode === 422 && error.reason === "billing_mode_required_on_create");
    const before = await inTenant((tx) => tx.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM tariffs WHERE tenant_id = ${tenant}::uuid`);
    assert.equal(Number(before[0]!.count), 0);
    const saved = await service.create(actor, { ...base, billingMode: "DAILY" });
    const rows = await inTenant((tx) => tx.$queryRaw<Array<{ billing_mode: string; applies_to_all_services: boolean }>>`SELECT billing_mode, applies_to_all_services FROM tariffs WHERE id = ${saved.id}::uuid`);
    assert.deepEqual(rows, [{ billing_mode: "DAILY", applies_to_all_services: true }]);
    await inTenant((tx) => tx.$executeRaw`UPDATE tariffs SET legacy_all_services = true WHERE id = ${saved.id}::uuid`);
    await assert.rejects(service.update(actor, saved.id, { unitPrice: 15 }), (error: any) => error.statusCode === 422 && error.reason === "tariff_incomplete");
    const unchanged = await inTenant((tx) => tx.$queryRaw<Array<{ unit_price: string; legacy_all_services: boolean }>>`SELECT unit_price::text, legacy_all_services FROM tariffs WHERE id = ${saved.id}::uuid`);
    assert.equal(Number(unchanged[0]?.unit_price), 10);
    assert.equal(unchanged[0]?.legacy_all_services, true);
    await service.update(actor, saved.id, { unitPrice: 15, appliesToAllServices: true });
    const converted = await inTenant((tx) => tx.$queryRaw<Array<{ unit_price: string; legacy_all_services: boolean }>>`SELECT unit_price::text, legacy_all_services FROM tariffs WHERE id = ${saved.id}::uuid`);
    assert.equal(Number(converted[0]?.unit_price), 15);
    assert.equal(converted[0]?.legacy_all_services, false);
  } finally {
    try {
      await withTenantRls(db, tenant, async (tx) => {
        await tx.tariff.deleteMany({ where: { tenant_id: tenant } });
        await tx.priceTable.deleteMany({ where: { tenant_id: tenant } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id: tenant } });
        await tx.user.deleteMany({ where: { tenant_id: tenant } });
        await tx.tenant.deleteMany({ where: { id: tenant } });
      });
    } finally {
      await db.$disconnect();
    }
  }
});
