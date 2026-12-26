import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { AmazonLocationGeocoder } from "../src/modules/work-orders/geocoding/amazon-location-geocoder.js";
import { buildGeocodeCapConsumer } from "../src/modules/work-orders/geocoding/geocoder.factory.js";
import { GeocoderUnavailableError } from "../src/modules/work-orders/geocoding/geocoder.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const tenantId = randomUUID();
const connectionString = process.env.DATABASE_URL ?? "";
let admin: PrismaClient;

before(async () => {
  assert.ok(connectionString, "DATABASE_URL obrigatória para teste -db");
  admin = createPrismaClient(connectionString);
  await admin.tenant.create({ data: { id: tenantId, name: "Geocode teste", slug: `geocode-${tenantId}` } });
  const branchId = await insertFilialSql(admin, tenantId);
  await admin.yard.createMany({ data: [
    { tenant_id: tenantId, branch_id: branchId, name: "Ativo 1", address: "Rua A", active: true },
    { tenant_id: tenantId, branch_id: branchId, name: "Ativo 2", address: "Rua B", active: true },
    { tenant_id: tenantId, branch_id: branchId, name: "Inativo", address: "Rua C", active: false },
  ] });
});

after(async () => {
  if (!admin) return;
  try {
    await admin.yard.deleteMany({ where: { tenant_id: tenantId } });
    await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  } finally {
    await admin.$disconnect();
  }
});

test("P-MAPA-3-db: conta somente pátios ativos reais para o teto da geocodificação", async () => {
  const counts = new Map<string, number>();
  const redis = { command: async (_command: string, ...args: readonly string[]) => {
    const key = args[2]!;
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    return next;
  } };
  let calls = 0;
  const geocoder = new AmazonLocationGeocoder({
    client: { geocode: async () => {
      calls += 1;
      return { ResultItems: [{ Position: [-46.6, -23.5], MatchScores: { Overall: 1 } }] };
    } },
    consumeCap: buildGeocodeCapConsumer(redis, 1, 100, () => new Date("2026-12-25T12:00:00Z"), new RlsPrismaYardRepository(admin)),
    minIntervalMs: 0,
  });
  assert.ok(await geocoder.geocode({ address: "Rua Um" }, tenantId));
  assert.ok(await geocoder.geocode({ address: "Rua Dois" }, tenantId));
  await assert.rejects(() => geocoder.geocode({ address: "Rua Três" }, tenantId), GeocoderUnavailableError);
  assert.equal(calls, 2);
});
