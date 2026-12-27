import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

const sql = readFileSync("prisma/migrations/20270106110000_reconcile_stripe_fee_platform/migration.sql", "utf8");
const rollback = sql.split("-- VOLTA:")[1].split("\n").filter(line => line.startsWith("-- "))
  .map(line => line.slice(3)).join("\n").split("BEGIN;")[1];
const down = "BEGIN;" + rollback;
const checkName = "billing_provider_reconciliations_fee_check";
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
const expected = `CHECK (
  (reason = 'provider_fee_missing' AND actual_provider_fee_cents IS NULL AND difference_cents IS NULL)
  OR (reason = 'provider_fee_matched' AND actual_provider_fee_cents IS NOT NULL
    AND actual_provider_fee_cents = expected_provider_fee_cents AND difference_cents IS NOT NULL AND difference_cents = 0)
  OR (reason = 'provider_fee_mismatch' AND actual_provider_fee_cents IS NOT NULL AND actual_provider_fee_cents >= 0
    AND actual_provider_fee_cents <> expected_provider_fee_cents AND difference_cents IS NOT NULL
    AND difference_cents = actual_provider_fee_cents - expected_provider_fee_cents)
)`;

test("T-3 drill · CHECK inteiro, preservação do legado, volta, reentrada e M-3b", async () => {
  assert.ok(process.env.DATABASE_URL);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const definition = async (table: string) => {
      const { rows } = await client.query(`
        SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conname = $1 AND conrelid = $2::regclass AND convalidated
      `, [checkName, table]);
      assert.equal(rows.length, 1);
      return normalize(rows[0].definition);
    };
    // O próprio Postgres normaliza a expressão independente e a instalada, incluindo os parênteses e casts.
    await client.query(`
      CREATE TEMP TABLE expected_fee (
        reason text, actual_provider_fee_cents int, expected_provider_fee_cents int, difference_cents int,
        CONSTRAINT ${checkName} ${expected}
      );
    `);
    const canonical = await definition("expected_fee");
    assert.equal(await definition("public.billing_provider_reconciliations"), canonical);
    // Simula a versão anterior numa tabela temporária, mantendo o histórico real fora do drill.
    await client.query(`
      CREATE TEMP TABLE billing_provider_reconciliations (
        id int PRIMARY KEY, reason text, expected_provider_fee_cents int, actual_provider_fee_cents int,
        difference_cents int, status text, decision_note text,
        CONSTRAINT billing_provider_reconciliations_reason_check CHECK (reason IN ('provider_fee_missing','provider_fee_mismatch'))
      );
      INSERT INTO billing_provider_reconciliations VALUES
        (1, 'provider_fee_missing', 100, NULL, NULL, 'CLOSED', 'Conferido'),
        (2, 'provider_fee_mismatch', 100, 70, -30, 'OPEN', NULL);
    `);
    const original = (await client.query("SELECT * FROM billing_provider_reconciliations ORDER BY id")).rows;
    await client.query(sql);
    assert.equal(await definition("pg_temp.billing_provider_reconciliations"), canonical);
    const legacy = (await client.query("SELECT * FROM billing_provider_reconciliations ORDER BY id")).rows;
    assert.deepEqual(legacy, original.map(row => ({ ...row, fee_basis: null, fee_conflicts: [] })));
    const insert = (reason: string, actual: number | null, difference: number | null) => client.query(
      "INSERT INTO billing_provider_reconciliations (id, reason, expected_provider_fee_cents, actual_provider_fee_cents, difference_cents) VALUES (3,$1,100,$2,$3)",
      [reason, actual, difference],
    );
    for (const [reason, actual, difference] of [
      ["provider_fee_missing", 0, 0], ["provider_fee_missing", null, 0],
      ["provider_fee_matched", null, 0], ["provider_fee_matched", 100, null],
      ["provider_fee_mismatch", null, 0], ["provider_fee_mismatch", 100, 0],
      ["provider_fee_mismatch", 130, -30], ["provider_fee_mismatch", 70, null],
    ] as const) {
      await assert.rejects(insert(reason, actual, difference), { code: "23514", constraint: checkName });
    }
    await client.query(down);
    assert.deepEqual((await client.query("SELECT * FROM billing_provider_reconciliations ORDER BY id")).rows, original);
    await client.query("UPDATE billing_provider_reconciliations SET actual_provider_fee_cents = 0 WHERE id = 1");
    await assert.rejects(client.query(sql), /Tarifas legadas incompatíveis/);
    await client.query("ROLLBACK");
    await client.query("UPDATE billing_provider_reconciliations SET actual_provider_fee_cents = NULL WHERE id = 1");
    await client.query(sql);
    assert.equal(await definition("pg_temp.billing_provider_reconciliations"), canonical);
    await client.query("BEGIN");
    try {
      const mutant = expected.replace("reason = 'provider_fee_matched' AND actual_provider_fee_cents IS NOT NULL",
        "reason = 'provider_fee_matched'");
      await client.query(`ALTER TABLE billing_provider_reconciliations DROP CONSTRAINT ${checkName},
        ADD CONSTRAINT ${checkName} ${mutant}`);
      await assert.rejects(
        assert.rejects(insert("provider_fee_matched", null, 0), { code: "23514", constraint: checkName }),
        { code: "ERR_ASSERTION" },
      );
    } finally {
      await client.query("ROLLBACK");
    }
    assert.equal(await definition("pg_temp.billing_provider_reconciliations"), canonical);
    await insert("provider_fee_matched", 100, 0);
    await assert.rejects(client.query(down), /A volta descartaria lastro ou parecer/);
    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
});
