import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export async function seedMemoryDailyPricing(tenantId: string, name = "Diária dos testes de cadastro"): Promise<string> {
  const [{ getMemoryServiceCatalogRepositoryForTests }, { getMemoryPriceTableRepositoryForTests }, { getMemoryTariffRepositoryForTests }] =
    await Promise.all([
      import("../../src/modules/service-catalog/service-catalog.service.js"),
      import("../../src/modules/price-tables/price-table.service.js"),
      import("../../src/modules/tariffs/tariff.service.js"),
    ]);
  const catalogs = getMemoryServiceCatalogRepositoryForTests();
  const existing = (await catalogs.list({ tenantId, search: name, limit: 50, offset: 0 })).items.find((item) => item.name === name);
  if (existing) return existing.id;
  const service = await catalogs.create({ tenantId, name, status: "active", requiresDestination: false });
  const table = await getMemoryPriceTableRepositoryForTests().create({
    tenantId, name: `Tabela ${name}`, currency: "BRL", version: 1, status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: service.id,
    unitPrice: 40, origin: "test", currency: "BRL", billingMode: "DAILY", status: "active",
  });
  return service.id;
}

export async function seedDbDailyPricing(admin: PrismaClient, tenantId: string): Promise<string> {
  const name = `Diária de teste ${randomUUID()}`;
  const service = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name, status: "active", is_active: true } });
  const table = await admin.priceTable.create({ data: {
    tenant_id: tenantId, name: `Tabela ${name}`, currency: "BRL", status: "published", is_active: true,
  } });
  await admin.tariff.create({ data: {
    tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id,
    unit_price: "40.00", currency: "BRL", billing_mode: "DAILY", origin: "test", status: "active", is_active: true,
  } });
  return service.id;
}
