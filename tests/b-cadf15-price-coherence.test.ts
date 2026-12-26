import assert from "node:assert/strict";
import test from "node:test";
const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
const complete = { name: "Example", category: "Other", serviceType: "other", isVehicleService: false };
const refused = (error: any) => error.statusCode === 422 && error.reason === "service_incomplete";

async function build() {
  const { ServiceCatalogService } = await import("../src/modules/service-catalog/service-catalog.service.js");
  const { InMemoryServiceCatalogRepository } = await import("../src/modules/service-catalog/service-catalog.repository.js");
  const repository = new InMemoryServiceCatalogRepository();
  return { repository, service: new ServiceCatalogService(repository) };
}

test("fixed price of zero is refused and nothing is stored", async () => {
  const { repository, service } = await build();
  await assert.rejects(service.create(actor, { ...complete, pricingMode: "fixed", basePrice: 0 }), refused);
  assert.equal((await repository.list({ tenantId: actor.tenantId, limit: 20, offset: 0 })).total, 0);
});

test("on estimate with a price is refused and nothing is stored", async () => {
  const { repository, service } = await build();
  await assert.rejects(service.create(actor, { ...complete, pricingMode: "on_estimate", basePrice: 10 }), refused);
  assert.equal((await repository.list({ tenantId: actor.tenantId, limit: 20, offset: 0 })).total, 0);
});

// The screen sends basePrice null when switching a priced service to "on estimate".
test("switching to on estimate with a null price clears the old price", async () => {
  const { service } = await build();
  const saved = await service.create(actor, { ...complete, pricingMode: "fixed", basePrice: 10 });
  const id = saved.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return assert.fail("unexpected id");
  const updated = await service.update(actor, id, { pricingMode: "on_estimate", basePrice: null });
  assert.equal(updated.basePrice, undefined);
  assert.equal(updated.pricingMode, "on_estimate");
});
