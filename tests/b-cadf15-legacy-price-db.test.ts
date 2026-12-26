import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { withUtcSessionTimezone } from "../src/database/pg-connection.js";
import { PrismaTariffRepository } from "../src/modules/tariffs/tariff-prisma.repository.js";

test("migration keeps the previous selected price for three billing modes", async () => {
  assert.ok(process.env.DATABASE_URL);
  const schema = `f15_${randomUUID().replaceAll("-", "")}`;
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  let prisma: PrismaClient | undefined;
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    await db.query("CREATE TABLE tariffs (LIKE public.tariffs INCLUDING DEFAULTS)");
    await db.query("ALTER TABLE tariffs DROP COLUMN applies_to_all_services, DROP COLUMN legacy_all_services");
    const tenant = randomUUID();
    const service = randomUUID();
    const samples = ["DAILY", "UNIT", "DISTANCE"].map((mode) => ({ mode, table: randomUUID() }));
    for (const sample of samples) {
      await db.query(`INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, unit_price, origin, billing_mode, valid_from, created_at)
        VALUES ($1, $2, $3, 23.47, 'test', $4, '2026-01-01', '2026-01-01'),
               ($1, $2, NULL, 99.99, 'test', $4, '2026-02-01', '2026-02-01')`, [tenant, sample.table, service, sample.mode]);
    }
    const before = new Map<string, string>();
    for (const sample of samples) {
      const result = await db.query("SELECT unit_price::text AS price FROM tariffs WHERE tenant_id = $1 AND price_table_id = $2 AND service_catalog_id = $3 ORDER BY valid_from DESC, created_at DESC, id ASC LIMIT 1", [tenant, sample.table, service]);
      before.set(sample.mode, result.rows[0].price);
    }
    await db.query(readFileSync(new URL("../prisma/migrations/20261229151000_tariff_scope_explicit/migration.sql", import.meta.url), "utf8"));
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: withUtcSessionTimezone(process.env.DATABASE_URL) }, { schema }) });
    const repo = new PrismaTariffRepository(prisma);
    for (const sample of samples) {
      const selected = await repo.findApplicable(tenant, service, undefined, new Set([sample.table]), new Date("2026-06-01"));
      assert.ok(selected, sample.mode);
      assert.equal(selected.billingMode, sample.mode);
      assert.equal(selected.unitPrice.toFixed(2), before.get(sample.mode), sample.mode);
    }
  } finally {
    await prisma?.$disconnect();
    await db.end();
  }
});
