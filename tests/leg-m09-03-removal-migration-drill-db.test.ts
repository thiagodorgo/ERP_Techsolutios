import "dotenv/config";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;
const expectedIndex = "create unique index process_charges_removal_client_action_key on public.process_charges using btree (tenant_id, client_action_id) where ((client_action_id is not null) and ((kind)::text = 'removal'::text))";

if (!connectionString) {
  test("tow_charge exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  test("T-13: tow_charge aditiva, transacional e rollback sentinela", async () => {
    const migration = await readFile(new URL("../prisma/migrations/20261210120000_m09_03_tow_charge/migration.sql", import.meta.url), "utf8");
    assert.match(migration, /^BEGIN;/m);
    assert.match(migration, /^COMMIT;/m);
    assert.doesNotMatch(migration.replace(/^--.*$/gm, ""), /\bDROP\b/i);

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const client = createPrismaClient(connectionString);
    try {
      const columns = await client.$queryRaw<Array<{ data_type: string; udt_name: string }>>`
        SELECT data_type, udt_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name='process_charges' AND column_name='client_action_id'`;
      assert.deepEqual(columns, [{ data_type: "uuid", udt_name: "uuid" }]);
      const indexes = await client.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
        SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname='public' AND tablename='process_charges' AND indexname='process_charges_removal_client_action_key'`;
      assert.equal(indexes.length, 1);
      assert.equal(normalize(indexes[0]!.indexdef), expectedIndex);

      const sentinel = `m0903b_sentinel_${Date.now()}`;
      await assert.rejects(() => client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`CREATE TABLE ${sentinel} (id integer)`);
        await tx.$executeRawUnsafe("SELECT 1/0");
      }));
      const residue = await client.$queryRawUnsafe<Array<{ name: string | null }>>("SELECT to_regclass($1)::text AS name", `public.${sentinel}`);
      assert.equal(residue[0]?.name, null, "DDL anterior à falha precisa ser revertido");
    } finally { await client.$disconnect(); }
  });
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/"/g, "").replace(/\s+/g, " ").trim();
}
