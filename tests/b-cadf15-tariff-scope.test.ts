import assert from "node:assert/strict";
import test from "node:test";
import { TariffService } from "../src/modules/tariffs/tariff.service.js";
import { InMemoryTariffRepository } from "../src/modules/tariffs/tariff.repository.js";
const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
const base = { priceTableId: "11111111-1111-4111-8111-111111111111", unitPrice: 10, origin: "manual", billingMode: "DAILY", validFrom: "2026-01-01" };
test("tariff requires an explicit all-services scope when no service is selected", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository);
  await assert.rejects(service.create(actor, base), (error: any) => error.statusCode === 422 && error.reason === "tariff_incomplete");
  const saved = await service.create(actor, { ...base, appliesToAllServices: true });
  assert.equal(saved.appliesToAllServices, true);
  assert.equal((await repository.list({ tenantId: actor.tenantId, limit: 20, offset: 0 })).total, 1);
});

test("tariff marked for all services resolves for a selected service", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository);
  const saved = await service.create(actor, { ...base, appliesToAllServices: true });
  const resolved = await repository.findApplicable(actor.tenantId, "22222222-2222-4222-8222-222222222222", undefined, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.equal(resolved?.id, saved.id);
});

test("specific service retains its price when an all-services tariff has the same effective date", async () => {
  const repository = new InMemoryTariffRepository();
  const service = new TariffService(repository);
  const id = "22222222-2222-4222-8222-222222222222";
  const specific = await service.create(actor, { ...base, serviceCatalogId: id, unitPrice: 23 });
  const resolve = () => repository.findApplicable(actor.tenantId, id, undefined, new Set([base.priceTableId]), new Date("2026-06-01"));
  assert.equal((await resolve())?.unitPrice, specific.unitPrice);
  await service.create(actor, { ...base, appliesToAllServices: true, unitPrice: 99 });
  assert.equal((await resolve())?.id, specific.id);
  assert.equal((await resolve())?.unitPrice, specific.unitPrice);
});
