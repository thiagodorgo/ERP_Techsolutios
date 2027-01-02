import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, after, test } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { loadDailyTariffBook, loadDailyTariffResolver } from "../src/modules/tariffs/daily-tariff-book.js";
import { createDailyPricer } from "../src/modules/charging/daily-price.js";
import { resolveTariff, type TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import { PrismaTariffRepository } from "../src/modules/tariffs/tariff-prisma.repository.js";
import { PrismaPriceTableRepository } from "../src/modules/price-tables/price-table-prisma.repository.js";
import { resolvePublishedPriceTableIdsScoped } from "../src/modules/price-tables/price-table-resolution.js";

let admin: PrismaClient;
let role: EphemeralRole;
const tenants: string[] = [];
before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required by backend-postgres");
  admin = createPrismaClient(process.env.DATABASE_URL);
  role = await createEphemeralRole(admin, process.env.DATABASE_URL, createPrismaClient, { sweepOrphans: false });
});
after(async () => {
  if (!admin) return;
  try {
    if (role) await role.drop();
    for (const id of tenants) {
      await admin.tariff.deleteMany({ where: { tenant_id: id } });
      await admin.priceTable.deleteMany({ where: { tenant_id: id } });
      await admin.serviceCatalog.deleteMany({ where: { tenant_id: id } });
      await admin.customer.deleteMany({ where: { tenant_id: id } });
      await admin.branch.deleteMany({ where: { tenant_id: id } });
      await admin.tenant.delete({ where: { id } });
    }
  } finally { await admin.$disconnect(); }
});
async function fixture() {
  const slug = `leidia-${randomUUID()}`;
  const tenant = await admin.tenant.create({ data: { name: slug, slug } });
  tenants.push(tenant.id);
  const service = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Daily" } });
  return { tenantId: tenant.id, serviceCatalogId: service.id };
}

test("livro igual a consulta direta", async () => {
  const own = await fixture();
  const other = await fixture();
  const branch = await admin.branch.create({ data: { tenant_id: own.tenantId, code: "A", name: "A" } });
  const customer = await admin.customer.create({ data: { tenant_id: own.tenantId, name: "Customer" } });
  const at = new Date("2027-01-02T15:00Z");
  // All eight buckets, including competing tables, inactive tariffs and customer-only tariffs.
  for (const branchId of [null, branch.id]) for (const scope of [null, "PUBLIC_AGREEMENT"]) for (const category of [null, "CAR"]) {
    for (const variant of ["a", "b", "inactive", "customer"]) {
      const table = await admin.priceTable.create({ data: { tenant_id: own.tenantId, name: randomUUID(), status: "published",
        branch_id: branchId, scope, vehicle_category: category, valid_from: new Date("2026-01-01T12:00Z") } });
      await admin.tariff.create({ data: { tenant_id: own.tenantId, price_table_id: table.id, service_catalog_id: own.serviceCatalogId,
        billing_mode: "DAILY", unit_price: variant === "inactive" ? 999 : variant === "customer" ? 888 : 40,
        origin: "test", is_active: variant !== "inactive", customer_id: variant === "customer" ? customer.id : null,
        valid_from: variant === "inactive" || variant === "customer" ? new Date("2027-01-02T12:00Z") : new Date("2027-01-01T12:00Z"),
        created_at: new Date("2026-01-01T12:00Z") } });
    }
  }
  const foreign = await admin.priceTable.create({ data: { tenant_id: other.tenantId, name: randomUUID(), status: "published" } });
  await admin.tariff.create({ data: { tenant_id: other.tenantId, price_table_id: foreign.id, service_catalog_id: other.serviceCatalogId, billing_mode: "DAILY", unit_price: 10000, origin: "test" } });
  await withTenantRls(role.client, own.tenantId, async (tx) => {
    const tariffs = new PrismaTariffRepository(tx);
    const tables = new PrismaPriceTableRepository(tx);
    const book = await loadDailyTariffBook(tx, own.tenantId, [own.serviceCatalogId], "America/Sao_Paulo");
    for (const branchId of [undefined, branch.id]) for (const scope of [undefined, "PUBLIC_AGREEMENT" as const]) for (const vehicleCategory of [undefined, "CAR"]) {
      const input = { ...own, branchId, scope, vehicleCategory, date: at, billingMode: "DAILY" as const };
      const direct = await resolveTariff(tariffs, (bucket) => resolvePublishedPriceTableIdsScoped(tables, bucket), input);
      const loaded = await book.resolve(input);
      assert.ok(direct);
      assert.equal(direct.unitPrice, 40);
      assert.deepEqual(loaded, direct);
    }
    const legacy = await loadDailyTariffResolver(tx, own.tenantId, [own.serviceCatalogId]);
    assert.equal(typeof legacy.dailyBook, "function");
    assert.deepEqual(await legacy({ ...own, date: at, billingMode: "DAILY" }), await book.resolve({ ...own, date: at }));
  }, { timeout: 30_000 });
});

test("consultas nao crescem com os dias", async () => {
  const own = await fixture();
  for (const [from, to, price] of [["2027-01-01T00:00Z", "2027-03-31T00:00Z", 43], ["2027-04-01T00:00Z", "2027-12-31T00:00Z", 83]] as const) {
    const table = await admin.priceTable.create({ data: { tenant_id: own.tenantId, name: randomUUID(), status: "published", valid_from: new Date(from), valid_to: new Date(to) } });
    await admin.tariff.create({ data: { tenant_id: own.tenantId, price_table_id: table.id, service_catalog_id: own.serviceCatalogId, billing_mode: "DAILY", unit_price: price, origin: "test" } });
  }
  for (const days of [1, 180]) await withTenantRls(role.client, own.tenantId, async (tx) => {
    let queries = 0;
    const counted = {
      priceTable: { findMany: (args: Parameters<typeof tx.priceTable.findMany>[0]) => { queries++; return tx.priceTable.findMany(args); } },
      tariff: { findMany: (args: Parameters<typeof tx.tariff.findMany>[0]) => { queries++; return tx.tariff.findMany(args); } },
    } as unknown as Prisma.TransactionClient;
    const resolve: TariffResolver = Object.assign(async () => { throw new Error("direct query forbidden"); }, {
      dailyBook: (tenantId: string, services: readonly string[], zone: string) => loadDailyTariffBook(counted, tenantId, services, zone),
    });
    const priceOf = createDailyPricer(resolve, { tenantId: own.tenantId, dailyServiceCatalogId: own.serviceCatalogId, timezone: "America/Sao_Paulo" });
    for (let i = 0; i < days; i++) {
      const day = new Date(Date.UTC(2027, 0, i + 1)).toISOString().slice(0, 10);
      const result = await priceOf(day);
      assert.equal(result?.unitPrice, day < "2027-04-01" ? 43 : 83);
      assert.equal(await priceOf(day), result);
    }
    assert.equal(queries, 2, `${days} days must load the same two collections`);
  }, { timeout: 30_000 });
});
