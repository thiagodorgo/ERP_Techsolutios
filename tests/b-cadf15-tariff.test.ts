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
const base = { priceTableId: "11111111-1111-4111-8111-111111111111", serviceCatalogId: "22222222-2222-4222-8222-222222222222", unitPrice: 10, origin: "manual" };

test("tariff creation requires billing mode and start date", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  await assert.rejects(service.create(actor, base), (error: any) => error.statusCode === 422 && error.reason === "billing_mode_required_on_create");
  await assert.rejects(service.create(actor, { ...base, billingMode: "DAILY" }), (error: any) => error.statusCode === 422 && error.reason === "tariff_incomplete");
  const saved = await service.create(actor, { ...base, billingMode: "DAILY", validFrom: "2026-01-01" });
  assert.equal(saved.billingMode, "DAILY");
  assert.equal((await repository.list({ tenantId: actor.tenantId, limit: 20, offset: 0 })).total, 1);
});
