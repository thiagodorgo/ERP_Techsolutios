import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const migration = new URL(
  "../prisma/migrations/20270110140300_payout_platform_internal_recipient/migration.sql",
  import.meta.url,
);
const accountCheck = "payout_recipients_active_account_check";
const confirmedAt = new Date("2026-12-28T12:00:00Z");

test("T-PLAT-02-db · CHECK de conta interna, ida e volta sem perda dos recebedores externos", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const sql = await readFile(migration, "utf8");
  assert.match(sql, /^BEGIN;\s+[\s\S]+\s+COMMIT;\s*$/);
  const ddl = sql.replace(/^BEGIN;/, "").replace(/COMMIT;\s*$/, "");
  const client = new Client({ connectionString });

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

    await client.query("BEGIN");
    await rejectInsert("PLATFORM", null, null);
    await client.query(ddl);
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
    await insert("PLATFORM", null, null);
  } finally {
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  }
});
