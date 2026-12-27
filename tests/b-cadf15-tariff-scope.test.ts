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
const base = { priceTableId: "11111111-1111-4111-8111-111111111111", unitPrice: 10, origin: "manual", billingMode: "DAILY", validFrom: "2026-01-01" };
test("tariff requires an explicit all-services scope when no service is selected", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  await assert.rejects(service.create(actor, base), (error: any) => error.statusCode === 422 && error.reason === "tariff_incomplete");
  const saved = await service.create(actor, { ...base, appliesToAllServices: true });
  assert.equal(saved.appliesToAllServices, true);
  assert.equal((await repository.list({ tenantId: actor.tenantId, limit: 20, offset: 0 })).total, 1);
});

test("tariff marked for all services resolves for a selected service", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  const saved = await service.create(actor, { ...base, appliesToAllServices: true });
  const resolved = await repository.findApplicable(actor.tenantId, "22222222-2222-4222-8222-222222222222", undefined, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.equal(resolved?.id, saved.id);
});

test("specific service retains its price when an all-services tariff has the same effective date", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  const id = "22222222-2222-4222-8222-222222222222";
  const specific = await service.create(actor, { ...base, serviceCatalogId: id, unitPrice: 23 });
  const resolve = () => repository.findApplicable(actor.tenantId, id, undefined, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.equal((await resolve())?.unitPrice, specific.unitPrice);
  await service.create(actor, { ...base, appliesToAllServices: true, unitPrice: 99 });
  assert.equal((await resolve())?.id, specific.id);
  assert.equal((await resolve())?.unitPrice, specific.unitPrice);
});

test("newer validity keeps precedence over service scope", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  const id = "22222222-2222-4222-8222-222222222222";
  const specific = await service.create(actor, { ...base, serviceCatalogId: id, unitPrice: 23 });
  const general = await service.create(actor, { ...base, appliesToAllServices: true, validFrom: "2026-02-01", unitPrice: 99 });
  const selected = await repository.findApplicable(actor.tenantId, id, undefined, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.notEqual(general.id, specific.id);
  assert.equal(selected?.id, general.id);
});

test("customer specificity keeps precedence over service scope", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  const id = "22222222-2222-4222-8222-222222222222";
  const customer = "33333333-3333-4333-8333-333333333333";
  const specific = await service.create(actor, { ...base, serviceCatalogId: id, unitPrice: 23 });
  const general = await service.create(actor, { ...base, appliesToAllServices: true, customerId: customer, unitPrice: 99 });
  const selected = await repository.findApplicable(actor.tenantId, id, customer, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.notEqual(general.id, specific.id);
  assert.equal(selected?.id, general.id);
});

test("legacy all-services tariff does not change the previous specific-service selection", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository, undefined, reach);
  const id = "22222222-2222-4222-8222-222222222222";
  const specific = await service.create(actor, { ...base, serviceCatalogId: id, unitPrice: 23 });
  await repository.create({ tenantId: actor.tenantId, priceTableId: base.priceTableId, appliesToAllServices: true, legacyAllServices: true, unitPrice: 99, currency: "BRL", origin: "legacy", status: "active", isActive: true, validFrom: new Date("2026-02-01") });
  const selected = await repository.findApplicable(actor.tenantId, id, undefined, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.equal(selected?.id, specific.id);
});

test("legacy all-services tariff alone remains inapplicable as before migration", async () => {
  const repository = new InMemoryTariffRepository();
  await repository.create({ tenantId: actor.tenantId, priceTableId: base.priceTableId, appliesToAllServices: true, legacyAllServices: true, unitPrice: 99, currency: "BRL", origin: "legacy", status: "active", isActive: true });
  const selected = await repository.findApplicable(actor.tenantId, "22222222-2222-4222-8222-222222222222", undefined, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.equal(selected, undefined);
});

test("tariff DTO distinguishes the inherited all-services scope", async () => {
  const { toTariffDto, toTariffListDto } = await import("../src/modules/tariffs/tariff.dto.js");
  const repo = new InMemoryTariffRepository();
  const tariff = await repo.create({ tenantId: actor.tenantId, priceTableId: base.priceTableId, appliesToAllServices: true, legacyAllServices: true, unitPrice: 99, currency: "BRL", origin: "legacy", status: "active" });
  assert.equal((toTariffDto(tariff) as any).legacyAllServices, true);
  assert.equal((toTariffListDto(await repo.list({ tenantId: actor.tenantId, limit: 20, offset: 0 })).items[0] as any).legacyAllServices, true);
});

test("editing a legacy tariff requires and saves an explicit scope", async () => {
  const repo = new InMemoryTariffRepository();
  const service = new TariffService(repo, undefined, reach);
  const tariff = await repo.create({ tenantId: actor.tenantId, priceTableId: base.priceTableId, appliesToAllServices: true, legacyAllServices: true, unitPrice: 99, currency: "BRL", origin: "legacy", status: "active", billingMode: "DAILY", validFrom: new Date("2026-01-01") });
  await assert.rejects(service.update(actor, tariff.id, { unitPrice: 100 }), (error: any) => error.statusCode === 422 && error.reason === "tariff_incomplete");
  assert.equal((await repo.findById(actor.tenantId, tariff.id))?.unitPrice, 99);
  const updated = await service.update(actor, tariff.id, { unitPrice: 100, appliesToAllServices: true });
  assert.equal(updated.legacyAllServices, false);
  assert.equal(updated.appliesToAllServices, true);
  assert.equal((await repo.findApplicable(actor.tenantId, "22222222-2222-4222-8222-222222222222", undefined, new Set([base.priceTableId]), new Date("2026-06-01")))?.id, tariff.id);
});
