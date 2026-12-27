import assert from "node:assert/strict";
import test from "node:test";
import { TariffService } from "../src/modules/tariffs/tariff.service.js";
import { InMemoryTariffRepository } from "../src/modules/tariffs/tariff.repository.js";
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
test("editing an incomplete tariff requires billing mode and start date", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  const old = await repository.create({ tenantId: actor.tenantId, priceTableId: "11111111-1111-4111-8111-111111111111", serviceCatalogId: "22222222-2222-4222-8222-222222222222", unitPrice: 10, currency: "BRL", origin: "manual", status: "active" });
  await assert.rejects(service.update(actor, old.id, { name: "Edited" }), (error: any) => error.statusCode === 422 && error.reason === "tariff_incomplete");
  const saved = await service.update(actor, old.id, { billingMode: "DAILY", validFrom: "2026-01-01" });
  assert.equal(saved.billingMode, "DAILY");
});
