import assert from "node:assert/strict";
import test from "node:test";
const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };

test("service creation requires category, pricing and explicit vehicle declaration", async () => {
  const { ServiceCatalogService } = await import("../src/modules/service-catalog/service-catalog.service.js");
  const { InMemoryServiceCatalogRepository } = await import("../src/modules/service-catalog/service-catalog.repository.js");
  const repository = new InMemoryServiceCatalogRepository();
  const service = new ServiceCatalogService(repository);
  await assert.rejects(service.create(actor, { name: "Example" }), (error: any) => error.statusCode === 422 && error.reason === "service_incomplete");
  await assert.rejects(service.create(actor, { name: "Example", category: "Other", serviceType: "other", pricingMode: "on_estimate" }), (error: any) => error.statusCode === 422 && error.reason === "service_is_vehicle_required");
  const saved = await service.create(actor, { name: "Example", category: "Other", serviceType: "other", pricingMode: "on_estimate", isVehicleService: false });
  assert.equal(saved.name, "Example");
  assert.equal(saved.pricingMode, "on_estimate");
  assert.equal(saved.isVehicleService, false);
  assert.equal(saved.basePrice, undefined);
  assert.equal((await repository.list({ tenantId: actor.tenantId, limit: 20, offset: 0 })).total, 1);
});

