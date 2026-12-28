import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270107052900_impound_payment_watch_recovery";
const checkName = "impound_payment_refs_recovery_claim_chk";
const dueName = "impound_payment_refs_recovery_due_idx";
const rearmName = "impound_payment_refs_recovery_rearm_idx";
const normalized = (sql: string) => sql.replace(/\s+/g, " ").trim();

test("T-5 F1a · prefixos atômicos, volta operacional, legado, índices e CHECK de posse", async () => {
  assert.ok(process.env.DATABASE_URL);
  const sql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0].code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const indices = async (schema: string) => (await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'impound_payment_refs'
        AND indexname IN ($2, $3) ORDER BY indexname`, [schema, dueName, rearmName],
    )).rows.map(({ indexdef }) => {
      const definition = normalized(indexdef);
      // PostgreSQL pode usar o alias da sessão ao decompilar um índice temporário.
      const canonical = schema.startsWith("pg_temp_")
        ? definition.replace(" ON pg_temp.impound_payment_refs ", ` ON ${schema}.impound_payment_refs `)
        : definition;
      return canonical.replace(` ON ${schema}.impound_payment_refs `, " ON impound_payment_refs ");
    });
    const expected = [
      `CREATE INDEX ${dueName} ON impound_payment_refs USING btree (tenant_id, next_check_at, intent_id) WHERE (next_check_at IS NOT NULL)`,
      `CREATE INDEX ${rearmName} ON impound_payment_refs USING btree (tenant_id, intent_id) WHERE ((provider = 'stripe'::text) AND (next_check_at IS NULL) AND (recovery_rearmed_at IS NULL) AND (recovery_closed_at IS NULL))`,
    ];
    const check = async (table: string) => (await db.query<{ definition: string }>(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2 AND convalidated",
      [table, checkName],
    )).rows.map(row => normalized(row.definition));
    const expectedCheck = ["CHECK (((recovery_claim_token IS NULL) = (recovery_claim_until IS NULL)))"];
    assert.deepEqual(await indices("public"), expected);
    assert.deepEqual(await check("public.impound_payment_refs"), expectedCheck);

    await db.query(`
      CREATE TEMP TABLE impound_payment_refs (
        intent_id uuid PRIMARY KEY, tenant_id uuid NOT NULL, provider text NOT NULL,
        watch text NOT NULL, next_check_at timestamptz(6)
      );
      INSERT INTO impound_payment_refs VALUES
        ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000002', 'stripe', 'open', '2027-02-01T00:00Z'),
        ('00000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000002', 'stripe', 'none', NULL);
    `);
    const rows = async () => (await db.query("SELECT * FROM pg_temp.impound_payment_refs ORDER BY intent_id")).rows;
    const previous = await rows();
    const [{ name }] = (await db.query<{ name: string }>("SELECT pg_my_temp_schema()::regnamespace::text AS name")).rows;
    const body = statements.slice(1, -1);
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query("BEGIN");
      for (const statement of body.slice(0, prefix)) await db.query(statement.text);
      await assert.rejects(db.query("SELECT * FROM pg_temp.migration_prefix_failure"), { code: "42P01" });
      await db.query("ROLLBACK");
      assert.deepEqual(await rows(), previous, `prefixo ${prefix}`);
      assert.deepEqual(await indices(name), []);
      assert.deepEqual(await check("pg_temp.impound_payment_refs"), []);
    }

    await db.query(sql);
    assert.deepEqual(await indices(name), expected);
    assert.deepEqual(await check("pg_temp.impound_payment_refs"), expectedCheck);
    for (const expression of ["recovery_claim_token = gen_random_uuid()", "recovery_claim_until = now()"]) {
      await assert.rejects(db.query("UPDATE pg_temp.impound_payment_refs SET " + expression), { code: "23514", constraint: checkName });
    }
    await assert.rejects(db.query("UPDATE pg_temp.impound_payment_refs SET recovery_attempts = -1"),
      { code: "23514", constraint: "impound_payment_refs_recovery_attempts_chk" });
    await assert.rejects(db.query("UPDATE pg_temp.impound_payment_refs SET recovery_cursor = 'evt_partial'"),
      { code: "23514", constraint: "impound_payment_refs_recovery_scan_chk" });
    await db.query("UPDATE pg_temp.impound_payment_refs SET recovery_claim_token = gen_random_uuid(), recovery_claim_until = now()");
    // A volta operacional conserva o DDL e desativa o consumidor. A projeção antiga continua lendo as mesmas linhas.
    assert.deepEqual((await db.query(`
      SELECT intent_id, tenant_id, provider, watch, next_check_at FROM pg_temp.impound_payment_refs ORDER BY intent_id
    `)).rows, previous);
  } finally {
    await db.end();
  }
});
