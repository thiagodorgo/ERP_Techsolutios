import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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

test("F16: falha em qualquer ponto da migração da área de topo desfaz tudo, e a inteira aplica", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required for this database test");
  const migration = readFileSync(new URL("../prisma/migrations/20261229121000_yard_area_top_unique/migration.sql", import.meta.url), "utf8");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const schema = `f16_drill_${randomUUID().replaceAll("-", "")}`;
  const objects = async () => {
    const found = await db.query(
      `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'enforce_top_name_unique') AS columns,
              (SELECT count(*)::int FROM information_schema.routines WHERE routine_schema = $1) AS functions,
              (SELECT count(*)::int FROM information_schema.triggers WHERE trigger_schema = $1) AS triggers,
              (SELECT count(*)::int FROM pg_indexes WHERE schemaname = $1 AND indexname = 'yard_areas_parent_name_unique') AS indexes`,
      [schema],
    );
    return found.rows[0];
  };
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    await db.query("CREATE TABLE yard_areas (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, yard_id uuid NOT NULL, parent_id uuid, name text NOT NULL)");
    const before = await objects();
    assert.deepEqual(before, { columns: 0, functions: 0, triggers: 0, indexes: 0 });
    for (const next of ["UPDATE yard_areas AS area", "CREATE FUNCTION", "CREATE TRIGGER", "CREATE UNIQUE INDEX", "COMMIT;"]) {
      assert.equal(migration.split(next).length, 2, `${next} aparece uma vez na migração`);
      await assert.rejects(db.query(migration.replace(next, () => `SELECT 1 / 0;\n${next}`)), (error: { code?: string }) => error.code === "22012", next);
      await db.query("ROLLBACK");
      assert.deepEqual(await objects(), before, `falha antes de ${next} não deixa nada`);
    }
    await db.query(migration);
    assert.deepEqual(await objects(), { columns: 1, functions: 1, triggers: 1, indexes: 1 });
  } finally {
    await db.query("ROLLBACK");
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  }
});
