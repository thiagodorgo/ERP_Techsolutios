import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaVehicleIdentityRepository } from "../src/modules/vehicle-identities/vehicle-identity-prisma.repository.js";
import { VehicleIdentityService } from "../src/modules/vehicle-identities/vehicle-identity.service.js";

async function seedActor(db: any) {
  const tag = randomUUID();
  const [tenant] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${tag}, ${tag}) RETURNING id::text`;
  const [user] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO users (tenant_id, name, email, status) VALUES (${tenant!.id}::uuid, ${tag}, ${`${tag}@example.com`}, 'active') RETURNING id::text`;
  return { tenantId: tenant!.id, userId: user!.id, roles: [], permissions: [] };
}

test("T-66: criação manual recusa placa repetida e mantém a identidade original", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const actor = await seedActor(db);
    const service = new VehicleIdentityService(new RlsPrismaVehicleIdentityRepository(db));
    const original = await service.create(actor, { plate: "ABC-1234" });
    await assert.rejects(() => service.create(actor, { plate: "abc1234" }), (error: any) => error.statusCode === 409 && error.reason === "identity_duplicate" && error.existingIdentityId === original.id);
    const identities = await service.list(actor, { plate: "ABC1234" });
    assert.deepEqual(identities.items.map((item) => item.id), [original.id]);
    // Atomicidade da recusa: a criação recusada não gravou uma segunda identidade (nem fundida, nem provisória).
    const count = await db.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM third_party_vehicle_identities WHERE tenant_id = ${actor.tenantId}::uuid AND plate_key = 'ABC1234'`;
    assert.equal(count[0]!.n, 1, "a recusa não gravou segunda linha");
  } finally {
    await db.$disconnect();
  }
});

test("T-66: duas criações manuais CONCORRENTES da mesma placa — uma vence, a outra recebe 409 identity_duplicate apontando a vencedora", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL!);
  try {
    const actor = await seedActor(db);
    const service = new VehicleIdentityService(new RlsPrismaVehicleIdentityRepository(db));
    // A trava consultiva por organização/placa (advisory lock na transação manual) serializa as duas: a segunda
    // espera a primeira confirmar e então acha a identidade existente — sem duplicata e sem erro opaco de driver.
    const [first, second] = await Promise.allSettled([
      service.create(actor, { plate: "XYZ-7890" }),
      service.create(actor, { plate: "xyz7890" }),
    ]);
    const fulfilled = [first, second].filter((result) => result.status === "fulfilled") as Array<PromiseFulfilledResult<{ id: string }>>;
    const rejected = [first, second].filter((result) => result.status === "rejected") as Array<PromiseRejectedResult>;
    assert.equal(fulfilled.length, 1, `exatamente uma criação vence (vieram ${fulfilled.length})`);
    assert.equal(rejected.length, 1, "exatamente uma é recusada");
    const error = rejected[0]!.reason as { statusCode: number; reason: string; existingIdentityId?: string };
    assert.equal(error.statusCode, 409);
    assert.equal(error.reason, "identity_duplicate");
    assert.equal(error.existingIdentityId, fulfilled[0]!.value.id, "a recusa aponta a identidade vencedora");
    const identities = await service.list(actor, { plate: "XYZ7890" });
    assert.deepEqual(identities.items.map((item) => item.id), [fulfilled[0]!.value.id], "uma identidade só para a placa");
  } finally {
    await db.$disconnect();
  }
});
