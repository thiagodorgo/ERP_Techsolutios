import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const migration = new URL(
  "../prisma/migrations/20270110141501_payout_platform_internal_recipient/migration.sql",
  import.meta.url,
);
const previousMigration = new URL(
  "../prisma/migrations/20270110134600_leg_m05_02_payout_allocation/migration.sql",
  import.meta.url,
);
const accountCheck = "payout_recipients_active_account_check";
const confirmedAt = new Date("2026-12-28T12:00:00Z");

test("T-PLAT-02-db · CHECK de conta interna, ida e volta sem perda dos recebedores externos", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const [sql, rollback] = (await readFile(migration, "utf8"))
    .replaceAll("\r\n", "\n").split(/^-- ROLLBACK[^\n]*\n/m);
  assert.ok(rollback);
  const down = rollback.replace(/^-- ?/gm, "").trim();
  assert.match(sql, /^BEGIN;\s+[\s\S]+\s+COMMIT;\s*$/);
  assert.match(down, /^BEGIN;\s+[\s\S]+\s+COMMIT;$/);
  const ddl = sql.replace(/^BEGIN;/, "").replace(/COMMIT;\s*$/, "");
  const previousFunction = (await readFile(previousMigration, "utf8"))
    .match(/CREATE FUNCTION "payout_capture_part_basis"\(\)[\s\S]*?\$\$;/)?.[0];
  assert.ok(previousFunction);
  const client = new Client({ connectionString });
  const readCapture = async () => {
    const result = await client.query<{ definition: string }>(`
      SELECT pg_get_functiondef(oid) AS definition
      FROM pg_proc
      WHERE pronamespace = pg_my_temp_schema()
        AND proname = 'payout_capture_part_basis' AND pronargs = 0
    `);
    assert.equal(result.rowCount, 1);
    return result.rows[0].definition;
  };

  const insert = (kind: string, ref: string | null, confirmed: Date | null, status = "ACTIVE") =>
    client.query(
      "INSERT INTO pg_temp.payout_recipients VALUES ($1, $2, $3, $4)",
      [kind, status, ref, confirmed],
    );

  async function rejectInsert(kind: string, ref: string | null, confirmed: Date | null, status?: string) {
    await client.query("SAVEPOINT rejected_recipient");
    try {
      await assert.rejects(insert(kind, ref, confirmed, status), { code: "23514", constraint: accountCheck });
    } finally {
      await client.query("ROLLBACK TO SAVEPOINT rejected_recipient");
      await client.query("RELEASE SAVEPOINT rejected_recipient");
    }
  }

  await client.connect();
  try {
    await client.query(`
      CREATE TEMP TABLE payout_recipients (
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        payment_account_ref TEXT,
        account_confirmed_at TIMESTAMPTZ,
        CONSTRAINT payout_recipients_active_account_check CHECK (
          status <> 'ACTIVE' OR (payment_account_ref IS NOT NULL AND account_confirmed_at IS NOT NULL)
        )
      )
    `);
    await insert("YARD", "yard-ref", confirmedAt);
    await insert("ORGANIZATION", "org-ref", confirmedAt);
    await client.query("SET search_path TO pg_temp, public");
    await client.query(previousFunction);
    const previousDefinition = await readCapture();

    await assert.rejects(client.query(`BEGIN; ${ddl} SELECT 1 / 0; COMMIT;`), { code: "22012" });
    await client.query("ROLLBACK");
    assert.equal(await readCapture(), previousDefinition);

    await client.query("BEGIN");
    await rejectInsert("PLATFORM", null, null);
    await client.query(ddl);
    const revisedDefinition = await readCapture();
    assert.match(revisedDefinition, /payout_residual_destination_ineligible/);
    assert.match(revisedDefinition, /payout_platform_destination_ineligible/);
    await insert("PLATFORM", null, null);
    await rejectInsert("PLATFORM", "platform-ref", confirmedAt);
    await rejectInsert("PLATFORM", "platform-ref", null, "PENDING_ACCOUNT");
    await rejectInsert("PLATFORM", null, confirmedAt);
    for (const kind of ["YARD", "ORGANIZATION"]) {
      await rejectInsert(kind, null, confirmedAt);
      await rejectInsert(kind, "external-ref", null);
    }
    await client.query("ROLLBACK");

    assert.deepEqual((await client.query(
      "SELECT kind, payment_account_ref FROM pg_temp.payout_recipients ORDER BY kind",
    )).rows, [
      { kind: "ORGANIZATION", payment_account_ref: "org-ref" },
      { kind: "YARD", payment_account_ref: "yard-ref" },
    ]);
    await client.query("BEGIN");
    await rejectInsert("PLATFORM", null, null);
    await client.query("ROLLBACK");

    await client.query(sql);
    assert.equal(await readCapture(), revisedDefinition);
    await client.query(down);
    assert.equal(await readCapture(), previousDefinition);
    await client.query("BEGIN");
    await rejectInsert("PLATFORM", null, null);
    await client.query("ROLLBACK");
    await client.query(sql);
    assert.equal(await readCapture(), revisedDefinition);
    await insert("PLATFORM", null, null);
  } finally {
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  }
});
