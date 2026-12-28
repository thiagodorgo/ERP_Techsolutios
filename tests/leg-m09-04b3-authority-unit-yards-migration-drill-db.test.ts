import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const sql = readFileSync(new URL("../prisma/migrations/20270106174600_m09_04b_authority_unit_yards/migration.sql", import.meta.url), "utf8");
const body = sql.replace(/^BEGIN;\s*/m, "").replace(/^COMMIT;\s*$/m, "");
const normalize = (s: string) => s.replaceAll('"', "").replace(/\s+/g, " ").trim();

test("T-52: vinculo unidade-patio preserva chaves, indices e politica tenant", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL necessario");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("BEGIN");
    const schema = `drill_${randomUUID().replaceAll("-", "")}`;
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET LOCAL search_path TO "${schema}", public`);
    await db.query("CREATE TABLE authority_units (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))");
    await db.query("CREATE TABLE yards (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))");
    await db.query(body);
    const { rows: constraints } = await db.query(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'authority_unit_yards'::regclass ORDER BY conname`);
    assert.deepEqual(constraints.map((r) => [r.conname, normalize(r.def)]), [
      ["authority_unit_yards_tenant_unit_fkey", "FOREIGN KEY (tenant_id, unit_id) REFERENCES authority_units(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
      ["authority_unit_yards_tenant_yard_fkey", "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
    ]);
    const { rows: indexes } = await db.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'authority_unit_yards' ORDER BY indexname`);
    assert.deepEqual(indexes.map((r) => [r.indexname, normalize(r.indexdef).replace(`${schema}.`, "")]), [
      ["authority_unit_yards_tenant_unit_yard_key", "CREATE UNIQUE INDEX authority_unit_yards_tenant_unit_yard_key ON authority_unit_yards USING btree (tenant_id, unit_id, yard_id)"],
      ["authority_unit_yards_tenant_yard_idx", "CREATE INDEX authority_unit_yards_tenant_yard_idx ON authority_unit_yards USING btree (tenant_id, yard_id)"],
    ]);
    const { rows: policies } = await db.query(`SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname, pg_get_expr(p.polqual, p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.oid = 'authority_unit_yards'::regclass`);
    assert.equal(policies.length, 1);
    assert.equal(policies[0].relrowsecurity, true);
    assert.equal(policies[0].relforcerowsecurity, true);
    assert.equal(policies[0].polname, "authority_unit_yards_tenant_isolation");
    assert.equal(normalize(policies[0].using_expr), "(tenant_id = (current_setting('app.current_tenant_id'::text, true))::uuid)");
    assert.equal(normalize(policies[0].check_expr), "(tenant_id = (current_setting('app.current_tenant_id'::text, true))::uuid)");
    const { rows: columns } = await db.query(`SELECT column_name, is_nullable, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'authority_unit_yards' ORDER BY ordinal_position`);
    assert.deepEqual(columns.map((r) => [r.column_name, r.is_nullable, r.data_type]), [
      ["tenant_id", "NO", "uuid"], ["unit_id", "NO", "uuid"], ["yard_id", "NO", "uuid"], ["is_active", "NO", "boolean"], ["created_by", "YES", "uuid"], ["updated_by", "YES", "uuid"], ["created_at", "NO", "timestamp with time zone"], ["updated_at", "NO", "timestamp with time zone"],
    ]);
    const [tenantA, tenantB, unit, yard] = Array.from({ length: 4 }, () => randomUUID());
    await db.query("INSERT INTO authority_units VALUES ($1, $2)", [tenantA, unit]);
    await db.query("INSERT INTO yards VALUES ($1, $2)", [tenantA, yard]);
    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantA]);
    await db.query("INSERT INTO authority_unit_yards (tenant_id, unit_id, yard_id) VALUES ($1, $2, $3)", [tenantA, unit, yard]);
    const foreignUnit = randomUUID();
    const foreignYard = randomUUID();
    await db.query("INSERT INTO authority_units VALUES ($1, $2)", [tenantB, foreignUnit]);
    await db.query("INSERT INTO yards VALUES ($1, $2)", [tenantB, foreignYard]);
    const inserted = await db.query("SELECT is_active, created_at IS NOT NULL AS created, updated_at IS NOT NULL AS updated FROM authority_unit_yards WHERE tenant_id = $1", [tenantA]);
    assert.deepEqual(inserted.rows[0], { is_active: true, created: true, updated: true });
    await db.query("SAVEPOINT duplicate_check");
    await assert.rejects(db.query("INSERT INTO authority_unit_yards (tenant_id, unit_id, yard_id) VALUES ($1, $2, $3)", [tenantA, unit, yard]), (e: any) => e.code === "23505");
    await db.query("ROLLBACK TO SAVEPOINT duplicate_check");
    for (const values of [[tenantA, foreignUnit, yard], [tenantA, unit, foreignYard], [tenantA, randomUUID(), yard], [tenantA, unit, randomUUID()]]) {
      await db.query("SAVEPOINT fk_check");
      await assert.rejects(db.query("INSERT INTO authority_unit_yards (tenant_id, unit_id, yard_id) VALUES ($1, $2, $3)", values), (e: any) => e.code === "23503");
      await db.query("ROLLBACK TO SAVEPOINT fk_check");
    }
    await db.query('DROP TABLE "authority_unit_yards"');
    await db.query(body);
    const { rows } = await db.query("SELECT count(*)::int AS n FROM authority_unit_yards");
    assert.equal(rows[0].n, 0);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
