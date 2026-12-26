import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaEconomicGroupsRepository } from "../src/modules/subscription-billing/economic-groups/economic-groups.prisma.js";
import { EconomicGroupsService } from "../src/modules/subscription-billing/economic-groups/economic-groups.service.js";

test("T-65: grupo sem gestor não é gravado", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const name = randomUUID();
    const service = new EconomicGroupsService(new PrismaEconomicGroupsRepository(db), { getTenant: async () => null, listTenantIds: async () => [] });
    await assert.rejects(() => service.createGroup({ name, actorId: null }), (error: any) => error.statusCode === 422 && error.reason === "manager_required");
    assert.equal(await db.economicGroup.count({ where: { name } }), 0);
  } finally {
    await db.$disconnect();
  }
});
