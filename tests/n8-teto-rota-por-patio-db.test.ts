import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { GeoRoutingService } from "../src/modules/geo-routing/geo-routing.service.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

test("contagem real exclui pátio inativo do teto de rotas", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Routing", slug: `routing-${tenantId}` } });
    const branchId = await insertFilialSql(db, tenantId);
    await db.yard.createMany({ data: [true, true, true, false].map(active => ({ tenant_id: tenantId, name: "Yard", address: "Street", branch_id: branchId, active })) });
    const yards = new PrismaYardRepository(db);
    const values = new Map<string, string>(); let calls = 0;
    const service = new GeoRoutingService({
      yards, enabled: true, routeTenantCap: 2, routeGlobalCap: 100, tollTenantCap: 1, tollGlobalCap: 100,
      loadEndpoints: async (_actor, id) => ({ start: [-46, -23], destination: [-47 + Number(id) / 100, -24] }),
      redis: { async command(command: string, ...args: readonly string[]) {
        if (command === "GET") return values.get(args[0]!) ?? null;
        if (command === "SET") { values.set(args[0]!, args[1]!); return "OK"; }
        if (command === "EVAL") { const key = args[2]!; const n = Number(values.get(key) ?? 0) + 1; values.set(key, String(n)); return n; }
        return null;
      } },
      client: { async calculateRoute() { calls++; return { distanceMeters: 1, durationSeconds: 1, geometry: [[-46, -23], [-47, -24]] }; } },
    });
    const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
    for (let i = 0; i < 7; i++) { const [result] = await service.batch(actor, [{ workOrderId: String(i) }]); assert.equal("mode" in result! && result.mode, i < 6 ? "road" : "straight-line"); }
    assert.equal(calls, 6);
  } finally {
    await db.yard.deleteMany({ where: { tenant_id: tenantId } });
    await db.branch.deleteMany({ where: { tenant_id: tenantId } });
    await db.tenant.deleteMany({ where: { id: tenantId } });
    await db.$disconnect();
  }
});
