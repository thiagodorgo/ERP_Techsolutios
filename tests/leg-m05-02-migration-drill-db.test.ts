import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";
import { withUtcSessionTimezone } from "../src/database/pg-connection.js";

const migrationName = "20270110071800_leg_m05_02_payout_allocation";
const marginMigrationName = "20270108085500_payout_platform_margin_rules";
const migrations = new URL("../prisma/migrations/", import.meta.url);
const readMigration = (name: string) => readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8");
const migration = readMigration(migrationName);
const tables = [
  "payout_allocations", "payout_charges", "payout_holds",
  "tenant_payout_settings", "yard_payout_tax_settings",
];

function transactionScript(sql: string): string {
  assert.match(sql, /^BEGIN;[\s\S]*\nCOMMIT;\s*$/);
  return sql;
}

async function applyPrefix(db: Client) {
  const prefix = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < migrationName)
    .map((entry) => entry.name)
    .sort();
  assert.ok(prefix.includes(marginMigrationName), "A migração de margem deve preceder a do livro");
  // Send each complete script in its own query so explicit transactions and function bodies stay intact.
  for (const name of prefix) {
    try {
      await db.query(readMigration(name));
    } catch (cause) {
      throw new Error(`Falha na migração anterior ${name}`, { cause });
    }
  }
}

test("T-11 · aplica, desfaz e reaplica a migração do livro, preservando recebedor legado", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
  const admin = new Client({ connectionString: withUtcSessionTimezone(connectionString) });
  const database = `payout_drill_${randomUUID().replaceAll("-", "")}`;
  const dbUrl = new URL(connectionString);
  dbUrl.pathname = `/${database}`;
  const db = new Client({ connectionString: withUtcSessionTimezone(dbUrl.toString()) });
  let created = false;
  try {
    await admin.connect();
    const applied = await admin.query(
      "SELECT finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name = $1",
      [migrationName],
    );
    assert.equal(applied.rowCount, 1);
    assert.ok(applied.rows[0].finished_at);
    assert.equal(applied.rows[0].rolled_back_at, null);

    const [up, down] = migration.replaceAll("\r\n", "\n").split(/^-- ROLLBACK[^\n]*\n/m);
    const forward = transactionScript(up.trim());
    const backward = transactionScript(down.trim().replace(/^-- ?/gm, ""));

    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    created = true;
    await db.connect();
    await db.query("SET search_path TO public");
    await applyPrefix(db);

    const tenantId = randomUUID();
    const yardId = randomUUID();
    const recipientId = randomUUID();
    const actorId = randomUUID();
    const effectiveFrom = new Date("2025-01-01T00:00:00Z");
    await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $2)", [tenantId, database]);
    await db.query("INSERT INTO yards (tenant_id, id, name, address) VALUES ($1, $2, 'Pátio', 'Rua 1')", [tenantId, yardId]);
    await db.query(
      `INSERT INTO payout_recipients (tenant_id, id, yard_id, display_name, created_by, updated_by, effective_from)
       VALUES ($1, $2, $3, 'Recebedor legado', $4, $4, $5)`,
      [tenantId, recipientId, yardId, actorId, effectiveFrom],
    );

    const assertMarginPresent = async () => {
      const result = await db.query("SELECT to_regclass('public.payout_platform_margin_rules') IS NOT NULL AS present");
      assert.deepEqual(result.rows, [{ present: true }]);
    };
    await assertMarginPresent();
    const ledgerTables = () => db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY tablename",
      [tables],
    );
    for (const step of ["apply", "reapply"]) {
      await db.query(forward);
      assert.deepEqual((await ledgerTables()).rows.map((row) => row.tablename), tables, step);
      assert.deepEqual((await db.query("SELECT id, yard_id, effective_from, kind FROM payout_recipients WHERE id = $1", [recipientId])).rows, [
        { id: recipientId, yard_id: yardId, effective_from: effectiveFrom, kind: "YARD" },
      ], step);
      if (step === "apply") {
        await db.query(backward);
        await assertMarginPresent();
        assert.equal((await ledgerTables()).rowCount, 0);
        assert.deepEqual((await db.query("SELECT id, yard_id, effective_from FROM payout_recipients WHERE id = $1", [recipientId])).rows, [
          { id: recipientId, yard_id: yardId, effective_from: effectiveFrom },
        ]);
        const { rows } = await db.query(
          "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'payout_recipients' AND column_name IN ('kind', 'yard_id')",
        );
        assert.deepEqual(rows, [{ column_name: "yard_id", is_nullable: "NO" }]);
      }
    }
  } finally {
    try {
      await db.end();
      if (created) await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
  }
});
