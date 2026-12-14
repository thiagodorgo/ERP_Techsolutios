import "dotenv/config";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;
const migration = new URL("../prisma/migrations/20261214130000_m04_03d_financial_title_abatements/migration.sql", import.meta.url);

if (!connectionString) {
  test("T17 exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para o drill." });
} else {
  test("drill confere por nome e texto inteiro todos os objetos do abatimento", async () => {
    const sql = await readFile(migration, "utf8");
    assert.match(sql, /^BEGIN;/m);
    assert.match(sql, /^COMMIT;/m);
    assert.doesNotMatch(sql, /\bDROP\b|CONCURRENTLY/);
    assert.equal((sql.match(/status = 'paid' AND/g) ?? []).length, 1);
    assert.equal((sql.match(/paid_amount \+ abatement_amount = amount/g) ?? []).length, 1);
    assert.equal((sql.match(/WHERE reverses_abatement_id IS NOT NULL/g) ?? []).length, 1);
    assert.equal((sql.match(/ALTER TABLE "financial_title_abatements" FORCE ROW LEVEL SECURITY;/g) ?? []).length, 1);

    const client = new Client({ connectionString });
    await client.connect();
    try {
      const indexes = await client.query<{ indexname: string; indexdef: string }>("SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='financial_title_abatements' ORDER BY indexname");
      assert.deepEqual(indexes.rows.map((row) => row.indexname), [
        "financial_title_abatements_one_reversal_key",
        "financial_title_abatements_pkey",
        "financial_title_abatements_tenant_id_id_key",
        "financial_title_abatements_tenant_settlement_key",
        "financial_title_abatements_tenant_title_idx",
      ]);
      assert.equal(indexes.rows.find((row) => row.indexname === "financial_title_abatements_one_reversal_key")?.indexdef,
        "CREATE UNIQUE INDEX financial_title_abatements_one_reversal_key ON public.financial_title_abatements USING btree (tenant_id, reverses_abatement_id) WHERE (reverses_abatement_id IS NOT NULL)");
      const policy = await client.query<{ qual: string; with_check: string }>("SELECT qual,with_check FROM pg_policies WHERE schemaname='public' AND tablename='financial_title_abatements' AND policyname='financial_title_abatements_tenant_isolation'");
      const expected = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
      assert.deepEqual(policy.rows, [{ qual: expected, with_check: expected }]);
      const oldCheck = await client.query("SELECT 1 FROM pg_constraint WHERE conname='financial_titles_paid_amount_check'");
      assert.equal(oldCheck.rowCount, 1, "restrição antiga permanece");
    } finally {
      await client.end();
    }
    const census = JSON.parse(await readFile(new URL("../config/census/metering/changes/b-leg-m04-03d-financial-title-abatements.json", import.meta.url), "utf8"));
    assert.deepEqual(census.operations, [{ kind: "include", table: "financial_title_abatements" }]);
  });
}
