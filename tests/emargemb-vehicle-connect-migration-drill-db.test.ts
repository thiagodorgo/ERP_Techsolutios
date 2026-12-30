import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const originalLedger = "20270111020000_vehicle_margin_ledger";
const migrations = [
  "20270114090100_vehicle_connect_accounts",
  "20270114090200_vehicle_direct_charge",
  "20270114090300_vehicle_connect_notice",
  "20270114090400_vehicle_margin_reversal",
  "20270114090500_vehicle_margin_dispute_completion",
];

const tablesAdded = [
  ["vehicle_connect_accounts", "vehicle_connect_binding_versions"],
  ["vehicle_direct_charge_attempts", "vehicle_direct_charge_outbox"],
  ["vehicle_connect_notice_cursors", "vehicle_connect_notice_inbox", "vehicle_margin_fee_evidence"],
  ["vehicle_margin_dispute_events", "vehicle_margin_return_requests"],
  [],
];

async function readMigration(name: string) {
  return readFile(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
}

async function catalog(client: Client) {
  return (await client.query<{ kind: string; name: string; definition: string }>(`
    SELECT 'column' AS kind, table_name || '.' || column_name AS name,
           data_type || ':' || is_nullable AS definition
      FROM information_schema.columns WHERE table_schema = current_schema()
    UNION ALL
    SELECT 'constraint', conname, pg_get_constraintdef(oid)
      FROM pg_constraint WHERE connamespace = current_schema()::regnamespace
    UNION ALL
    SELECT 'index', indexname, indexdef
      FROM pg_indexes WHERE schemaname = current_schema()
    UNION ALL
    SELECT 'function', proname, pg_get_functiondef(oid)
      FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
    UNION ALL
    SELECT 'policy', tablename || '.' || policyname, qual || ':' || with_check
      FROM pg_policies WHERE schemaname = current_schema()
    UNION ALL
    SELECT 'table', relname, relrowsecurity::text || ':' || relforcerowsecurity::text
      FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r'
    UNION ALL
    SELECT 'trigger', t.tgname, pg_get_triggerdef(t.oid)
      FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid
      WHERE r.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal
    ORDER BY kind, name
  `)).rows;
}

test("etapas 6, 8, 9 e 10 · cada prefixo deixa o catálogo intacto após rollback", async t => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const client = new Client({ connectionString });
  const schema = "vehicle_connect_" + randomUUID().replaceAll("-", "");
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE yards (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE platform_payout_share_rates (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE impound_payment_intents (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE impound_payment_receipts (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
    `);
    await client.query(await readMigration(originalLedger));

    for (const [index, name] of migrations.entries()) {
      await t.test(name, async () => {
        const sql = await readMigration(name);
        const statements = splitStatements(sql);
        assert.match(statements[0]!.text, /^BEGIN$/i);
        assert.match(statements.at(-1)!.text, /^COMMIT$/i);
        const body = statements.slice(1, -1);
        const before = await catalog(client);
        for (const [position] of body.entries()) {
          await client.query("BEGIN");
          try {
            for (const statement of body.slice(0, position + 1)) await client.query(statement.text);
            await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
          } finally {
            await client.query("ROLLBACK");
          }
          assert.deepEqual(await catalog(client), before, `prefixo ${position + 1}`);
        }
        await client.query(sql);
        const tables = (await catalog(client)).filter(row => row.kind === "table" && tablesAdded[index]!.includes(row.name));
        assert.deepEqual(tables.map(row => [row.name, row.definition]), tablesAdded[index]!.map(table => [table, "true:true"]));
      });
    }
  } finally {
    await client.query("ROLLBACK");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
