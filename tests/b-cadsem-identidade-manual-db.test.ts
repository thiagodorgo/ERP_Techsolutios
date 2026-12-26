import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaVehicleIdentityRepository } from "../src/modules/vehicle-identities/vehicle-identity-prisma.repository.js";
import { VehicleIdentityService } from "../src/modules/vehicle-identities/vehicle-identity.service.js";

test("T-66: criação manual recusa placa repetida e mantém a identidade original", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const tag = randomUUID();
    const [tenant] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${tag}, ${tag}) RETURNING id::text`;
    const [user] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO users (tenant_id, name, email, status) VALUES (${tenant!.id}::uuid, ${tag}, ${`${tag}@example.com`}, 'active') RETURNING id::text`;
    const actor = { tenantId: tenant!.id, userId: user!.id, roles: [], permissions: [] };
    const service = new VehicleIdentityService(new RlsPrismaVehicleIdentityRepository(db));
    const original = await service.create(actor, { plate: "ABC-1234" });
    await assert.rejects(() => service.create(actor, { plate: "abc1234" }), (error: any) => error.statusCode === 409 && error.reason === "identity_duplicate" && error.existingIdentityId === original.id);
    const identities = await service.list(actor, { plate: "ABC1234" });
    assert.deepEqual(identities.items.map((item) => item.id), [original.id]);
  } finally {
    await db.$disconnect();
  }
});
