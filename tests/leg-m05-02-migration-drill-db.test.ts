import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";
import { withUtcSessionTimezone } from "../src/database/pg-connection.js";

const migrationName = "20270107053500_leg_m05_02_payout_allocation";
const migration = readFileSync(new URL(
  `../prisma/migrations/${migrationName}/migration.sql`,
  import.meta.url,
), "utf8");
const tables = [
  "payout_allocations", "payout_charges", "payout_holds",
  "tenant_payout_settings", "yard_payout_tax_settings",
];

function transactionBody(sql: string): string {
  assert.match(sql, /^BEGIN;[\s\S]*\nCOMMIT;\s*$/);
  return sql.trim().slice("BEGIN;".length, -"COMMIT;".length);
}

test("T-11 · aplica, desfaz e reaplica a migração do livro, preservando recebedor legado", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
  const db = new Client({ connectionString: withUtcSessionTimezone(connectionString) });
  await db.connect();
  try {
    const applied = await db.query(
      "SELECT finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name = $1",
      [migrationName],
    );
    assert.equal(applied.rowCount, 1);
    assert.ok(applied.rows[0].finished_at);
    assert.equal(applied.rows[0].rolled_back_at, null);

    const [up, down] = migration.replaceAll("\r\n", "\n").split(/^-- ROLLBACK[^\n]*\n/m);
    const forward = transactionBody(up.trim());
    const backward = transactionBody(down.trim().replace(/^-- ?/gm, ""));

    // The enclosing transaction keeps the drill isolated from the deployed schema.
    const namespace = `payout_drill_${randomUUID().replaceAll("-", "")}`;
    await db.query("BEGIN");
    await db.query(`CREATE SCHEMA "${namespace}"; SET LOCAL search_path TO "${namespace}", public`);
    await db.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE yards (tenant_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (tenant_id, id));
      CREATE TABLE impound_payment_intents (tenant_id uuid NOT NULL, id uuid NOT NULL, process_id uuid NOT NULL, PRIMARY KEY (tenant_id, id));
      CREATE TABLE payout_recipients (tenant_id uuid NOT NULL, id uuid NOT NULL, yard_id uuid NOT NULL, effective_from timestamptz, PRIMARY KEY (tenant_id, id),
        FOREIGN KEY (tenant_id, yard_id) REFERENCES yards (tenant_id, id));
      CREATE TABLE payout_rules (tenant_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (tenant_id, id));
      CREATE TABLE yard_payout_profiles (tenant_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (tenant_id, id));
    `);
    const tenantId = randomUUID();
    const yardId = randomUUID();
    const recipientId = randomUUID();
    await db.query("INSERT INTO yards VALUES ($1, $2)", [tenantId, yardId]);
    const effectiveFrom = new Date("2025-01-01T00:00:00Z");
    await db.query("INSERT INTO payout_recipients VALUES ($1, $2, $3, $4)", [tenantId, recipientId, yardId, effectiveFrom]);

    const ledgerTables = () => db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename = ANY($2::text[]) ORDER BY tablename",
      [namespace, tables],
    );
    for (const step of ["apply", "reapply"]) {
      await db.query(forward);
      assert.deepEqual((await ledgerTables()).rows.map((row) => row.tablename), tables, step);
      assert.deepEqual((await db.query("SELECT id, yard_id, effective_from, kind FROM payout_recipients")).rows, [
        { id: recipientId, yard_id: yardId, effective_from: effectiveFrom, kind: "YARD" },
      ], step);
      if (step === "apply") {
        await db.query(backward);
        assert.equal((await ledgerTables()).rowCount, 0);
        assert.deepEqual((await db.query("SELECT id, yard_id, effective_from FROM payout_recipients")).rows, [
          { id: recipientId, yard_id: yardId, effective_from: effectiveFrom },
        ]);
        const { rows } = await db.query(
          "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'payout_recipients' AND column_name IN ('kind', 'yard_id')",
          [namespace],
        );
        assert.deepEqual(rows, [{ column_name: "yard_id", is_nullable: "NO" }]);
      }
    }
  } finally {
    try { await db.query("ROLLBACK"); } finally { await db.end(); }
  }
});
