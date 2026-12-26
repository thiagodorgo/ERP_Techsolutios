import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createPrismaJurisdictionRepository } from "../src/modules/jurisdiction/jurisdiction-prisma.repository.js";
import { JurisdictionService } from "../src/modules/jurisdiction/jurisdiction.service.js";

test("T-64: falha ao vincular pátio desfaz o perfil inteiro", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const tag = randomUUID();
    const rows = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${tag}, ${tag}) RETURNING id::text`;
    const tenantId = rows[0]!.id;
    const users = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO users (tenant_id, name, email, status) VALUES (${tenantId}::uuid, ${tag}, ${`${tag}@example.com`}, 'ACTIVE') RETURNING id::text`;
    const service = new JurisdictionService(createPrismaJurisdictionRepository(db), { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    const actor = { tenantId, userId: users[0]!.id, roles: [], permissions: [] };
    await assert.rejects(
      () => service.create(actor, { name: tag, scope: "PUBLIC_AGREEMENT", appliesToAllYards: false, yardIds: [randomUUID()] }),
      (error: any) => error.code === "P2010" && error.meta?.code === "23503",
    );
    const remaining = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid AND name = ${tag}`;
    assert.equal(Number(remaining[0]!.count), 0);
    const links = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM jurisdiction_profile_yards WHERE tenant_id = ${tenantId}::uuid`;
    assert.equal(Number(links[0]!.count), 0);
  } finally {
    await db.$disconnect();
  }
});
