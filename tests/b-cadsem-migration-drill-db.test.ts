import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

test("F15 migrations preserve old prices, infer only known vehicle types and preserve tariff scope", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required for this database test");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("CREATE TEMP TABLE service_catalog (base_price numeric, service_type text)");
    await db.query("CREATE TEMP TABLE tariffs (service_catalog_id uuid)");
    await db.query("INSERT INTO service_catalog VALUES (10, 'reboque'), (NULL, 'residencial'), (NULL, 'outro')");
    await db.query("INSERT INTO tariffs VALUES (NULL), ('11111111-1111-4111-8111-111111111111')");
    await db.query(readFileSync(new URL("../prisma/migrations/20261229150000_service_pricing_mode/migration.sql", import.meta.url), "utf8"));
    await db.query(readFileSync(new URL("../prisma/migrations/20261229151000_tariff_scope_explicit/migration.sql", import.meta.url), "utf8"));
    const services = await db.query("SELECT pricing_mode, is_vehicle_service FROM service_catalog ORDER BY service_type");
    assert.deepEqual(services.rows, [
      { pricing_mode: "on_estimate", is_vehicle_service: null },
      { pricing_mode: "fixed", is_vehicle_service: true },
      { pricing_mode: "on_estimate", is_vehicle_service: false },
    ]);
    const tariffs = await db.query("SELECT applies_to_all_services FROM tariffs ORDER BY service_catalog_id NULLS FIRST");
    assert.deepEqual(tariffs.rows, [{ applies_to_all_services: true }, { applies_to_all_services: false }]);
  } finally {
    await db.end();
  }
});
