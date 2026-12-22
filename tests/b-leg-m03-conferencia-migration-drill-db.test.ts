import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

// B-LEG-M03-CONFERENCIA-PERIODO (F1) — drill da migração 20261222120000_legacy_check_other_charges num banco descartável:
// falha injetada em cada prefixo, ida, CHECKs, volta atrás (a que está escrita no cabeçalho do arquivo) e nova ida.
const url = process.env.DATABASE_URL;
const read = (name: string): string =>
  readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

if (!url) {
  test("B-LEG-M03-CONFERENCIA drill requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const up = read("20261222120000_legacy_check_other_charges");
  const previous = read("20261221072000_legacy_billed_period_checks");
  const statements = up.split("\n").filter((line) => !line.startsWith("--")).join("\n").split(";").map((part) => part.trim()).filter(Boolean);
  // A volta atrás é o texto comentado do cabeçalho: o que está escrito é o que roda aqui.
  const down = up.slice(up.indexOf("-- Volta atrás")).split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(3)).join("\n");

  test("migracao legacy_check_other_charges: prefixo, ida, volta e nova ida", async () => {
    assert.equal(statements[0], "BEGIN");
    assert.equal(statements.at(-1), "COMMIT");
    const steps = statements.slice(1, -1);
    assert.equal(steps.length, 2);
    assert.ok(steps.every((step) => step.startsWith('ALTER TABLE "legacy_billed_period_checks"')), "só acréscimo na tabela da conferência");
    assert.match(down, /DROP COLUMN "other_charge_ids",\s+DROP COLUMN "other_charges"/);

    const name = `conf_drill_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    const target = new URL(url);
    target.pathname = `/${name}`;
    let client: pg.Client | undefined;
    try {
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
      const db = new pg.Client({ connectionString: target.toString() });
      client = db;
      await db.connect();
      await db.query("CREATE TABLE tenants (id uuid PRIMARY KEY); CREATE TABLE impound_processes (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id));");
      await db.query(previous);
      const [tenant, process] = [randomUUID(), randomUUID()];
      await db.query("INSERT INTO tenants VALUES ($1)", [tenant]);
      await db.query("INSERT INTO impound_processes VALUES ($1, $2)", [tenant, process]);
      const insert = (columns = "", values = "") => db.query(
        `INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, checked_by${columns})
         VALUES ($1::uuid, $2::uuid, 'confirmed', $1::uuid${values})`,
        [tenant, process],
      );
      await insert();

      const shape = async (): Promise<Record<string, unknown>> => (await db.query(`
        SELECT (SELECT json_agg(json_build_array(attname, format_type(atttypid, atttypmod), attnotnull) ORDER BY attname) FROM pg_attribute
                 WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) AS columns,
               (SELECT json_agg(json_build_array(conname, pg_get_constraintdef(oid)) ORDER BY conname) FROM pg_constraint WHERE conrelid = c.oid) AS constraints,
               (SELECT json_agg(json_build_array(polname, pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))) FROM pg_policy WHERE polrelid = c.oid) AS policies,
               c.relrowsecurity, c.relforcerowsecurity
        FROM pg_class c WHERE c.oid = 'legacy_billed_period_checks'::regclass`)).rows[0];
      const base = await shape();

      for (let k = 1; k <= steps.length; k += 1) {
        await assert.rejects(db.query(`BEGIN; ${steps.slice(0, k).join("; ")}; SELECT 1/0; COMMIT;`), /division by zero/);
        await db.query("ROLLBACK");
        assert.deepEqual(await shape(), base, `falha depois do passo ${k} não deixa resto`);
      }

      await db.query(up);
      const applied = await shape();
      assert.deepEqual([applied.relrowsecurity, applied.relforcerowsecurity], [true, true], "RLS habilitado e forçado");
      assert.deepEqual(applied.policies, base.policies, "a política de isolamento não muda");
      const [old] = (await db.query("SELECT other_charges, other_charge_ids FROM legacy_billed_period_checks")).rows;
      assert.deepEqual([old.other_charges, old.other_charge_ids], [null, []], "registro antigo fica sem resposta");
      await insert(", other_charges", ", 'none'");
      await insert(", other_charges, other_charge_ids", ", 'posted', ARRAY[gen_random_uuid()]");
      for (const [columns, values, code] of [
        [", other_charges", ", 'posted'", "23514"], [", other_charges", ", 'talvez'", "23514"], [", other_charge_ids", ", NULL", "23502"],
      ] as const) {
        await assert.rejects(insert(columns, values), (error: unknown) => (error as { code: string }).code === code, values);
      }

      await db.query(down);
      assert.deepEqual(await shape(), base, "a volta atrás devolve a tabela de antes");
      await db.query(up);
      assert.deepEqual(await shape(), applied, "e a nova ida, a de depois");
    } finally {
      await client?.end();
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end();
    }
  });
}
