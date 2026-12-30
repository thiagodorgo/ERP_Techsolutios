import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migrations = [
  ["20270118200000_auction_winner_versions", "auction_sale_winner_versions", null],
  ["20270118201000_auction_receipt_imports", "auction_receipt_imports", null],
  ["20270118202000_auction_accounting", "auction_accounting_receipts", null],
  ["20270117090100_payout_refund_observations", "payout_outbox_events", "refund_observation_tokens"],
  ["20270117090200_payout_refund_recovery_evidence", "payout_outbox_events", "refund_recovery_evidence"],
] as const;

for (const [migration, table, column] of migrations) {
  test(`${migration}: cada prefixo DDL reverte integralmente`, { skip: !process.env.DATABASE_URL && "PostgreSQL fornecido pelo CI" }, async () => {
    const statements = splitStatements(readFileSync(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8"));
    assert.equal(statements[0]?.code, "BEGIN");
    assert.equal(statements.at(-1)?.code, "COMMIT");
    const body = statements.slice(1, -1);
    const db = new Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 15000 });
    const schema = `gfimleilb_${randomUUID().replaceAll("-", "")}`;
    await db.connect();
    try {
      for (let prefix = 1; prefix <= body.length; prefix++) {
        await db.query(statements[0]!.text);
        try {
          await db.query(`CREATE SCHEMA ${schema}`);
          await db.query(`SET LOCAL search_path TO ${schema}, public`);
          for (const prerequisite of ["impound_processes", "auction_attempts", "parties", "process_party_roles", "users", "financial_accounts", "financial_titles", "financial_entries"]) {
            await db.query(`CREATE TABLE ${prerequisite} (tenant_id uuid, id uuid, UNIQUE(tenant_id,id))`);
          }
          await db.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
          await db.query("CREATE TABLE process_charges (tenant_id uuid, id uuid, total_amount numeric)");
          await db.query("CREATE TABLE payout_outbox_events (id uuid PRIMARY KEY)");
          await db.query("INSERT INTO payout_outbox_events VALUES (gen_random_uuid())");
          await db.query("INSERT INTO process_charges VALUES (gen_random_uuid(),gen_random_uuid(),123.45)");
          for (const statement of body.slice(0, prefix)) await db.query(statement.text);
          if (prefix === body.length) {
            assert.equal((await db.query("SELECT count(*)::int AS n FROM process_charges")).rows[0].n, 1);
            assert.ok((await db.query("SELECT to_regclass($1) AS target", [`${schema}.${table}`])).rows[0].target);
            if (column) {
              assert.equal((await db.query("SELECT count(*)::int AS n FROM payout_outbox_events")).rows[0].n, 1);
              assert.equal((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND column_name=$3", [schema, table, column])).rows[0].n, 1);
            }
          }
          await assert.rejects(db.query("SELECT 1/0"), { code: "22012" });
        } finally {
          await db.query("ROLLBACK");
        }
        assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname=$1", [schema])).rows[0].n, 0, `prefixo ${prefix}: nenhum objeto persiste`);
      }
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  });
}
