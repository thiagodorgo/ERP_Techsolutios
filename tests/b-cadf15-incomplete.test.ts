import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryServiceCatalogRepository } from "../src/modules/service-catalog/service-catalog.repository.js";
import { ServiceCatalogService } from "../src/modules/service-catalog/service-catalog.service.js";
import { InMemoryTariffRepository } from "../src/modules/tariffs/tariff.repository.js";
import { TariffService } from "../src/modules/tariffs/tariff.service.js";
const existingTableId = "11111111-1111-4111-8111-111111111111";
const reach = {
  accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
  priceTables: {
    findById: async (tenantId: string, id: string) => id === existingTableId
      ? { id, tenantId, name: "F15", currency: "BRL", version: 1, status: "draft" as const, isActive: true, createdAt: new Date(0), updatedAt: new Date(0) }
      : undefined,
  },
};
const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
test("incomplete filters return only legacy records missing requirements", async () => {
  const services = new InMemoryServiceCatalogRepository();
  const service = new ServiceCatalogService(services);
  await services.create({ tenantId: actor.tenantId, name: "Legacy", requiresDestination: false, status: "active" });
  await service.create(actor, { name: "Complete", category: "General", serviceType: "other", pricingMode: "on_estimate", isVehicleService: false });
  const result = await service.list(actor, { incomplete: true });
  assert.deepEqual(result.items.map((item) => item.name), ["Legacy"]);
  const tariffs = new InMemoryTariffRepository(async (_tenantId, id) => id === existingTableId ? null : undefined);
  const tariff = new TariffService(tariffs, undefined, reach);
  const priceTableId = "11111111-1111-4111-8111-111111111111";
  const serviceCatalogId = "22222222-2222-4222-8222-222222222222";
  await tariffs.create({ tenantId: actor.tenantId, priceTableId, serviceCatalogId, unitPrice: 10, currency: "BRL", origin: "manual", status: "active", name: "Legacy" });
  await tariff.create(actor, { priceTableId, serviceCatalogId, unitPrice: 10, origin: "manual", billingMode: "DAILY", validFrom: "2026-01-01", name: "Complete" });
  const tariffResult = await tariff.list(actor, { incomplete: true });
  assert.deepEqual(tariffResult.items.map((item) => item.name), ["Legacy"]);
});
