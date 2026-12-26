import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { PrismaServiceCatalogRepository } from "../src/modules/service-catalog/service-catalog-prisma.repository.js";
import { ServiceCatalogService } from "../src/modules/service-catalog/service-catalog.service.js";

test("F15 service validation and pricing fields persist in Postgres", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required for this database test");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("rollback test transaction");
  const tenant = randomUUID();
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenant}::uuid, ${"F15 test"}, ${`f15-${tenant}`})`;
      await setTenantRlsContext(tx, tenant);
      const service = new ServiceCatalogService(new PrismaServiceCatalogRepository(tx));
      const actor = { tenantId: tenant, userId: randomUUID(), roles: [], permissions: [] };
      await assert.rejects(service.create(actor, { name: "Incomplete" }), (error: any) => error.statusCode === 422 && error.reason === "service_incomplete");
      const created = await service.create(actor, { name: "Complete", category: "General", serviceType: "other", pricingMode: "on_estimate", isVehicleService: false });
      const rows = await tx.$queryRaw<Array<{ pricing_mode: string; is_vehicle_service: boolean; base_price: null }>>`SELECT pricing_mode, is_vehicle_service, base_price FROM service_catalog WHERE id = ${created.id}::uuid`;
      assert.deepEqual(rows, [{ pricing_mode: "on_estimate", is_vehicle_service: false, base_price: null }]);
      await tx.$executeRaw`UPDATE service_catalog SET category = ${"   "} WHERE id = ${created.id}::uuid`;
      const incomplete = await service.list(actor, { incomplete: true });
      assert.equal(incomplete.total, 1);
      assert.equal(incomplete.items[0]?.id, created.id);
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
