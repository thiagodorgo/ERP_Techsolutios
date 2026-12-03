import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const MIGRATION = "20261202230000_add_legacy_retention";
const sql = readFileSync(`prisma/migrations/${MIGRATION}/migration.sql`, "utf8");

test("B-LEG-M14-12 drill: migração cria ordem, política e RLS sem operação destrutiva", () => {
  assert.match(sql, /CREATE TABLE "legacy_retention_orders"/);
  assert.match(sql, /ADD COLUMN "retention_expires_at"/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /^\s*(?:DROP|TRUNCATE|DELETE\s+FROM)\b/im);
});

test("B-LEG-M14-12 drill DB: catálogo aplicado contém a tabela e as três colunas", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const columns = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='historical_attachments' AND column_name LIKE 'retention_%' ORDER BY column_name`,
    );
    assert.deepEqual(columns.map((row) => row.column_name), ["retention_class", "retention_expires_at", "retention_policy_key"]);
    const rls = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname='legacy_retention_orders'`,
    );
    assert.deepEqual(rls[0], { relrowsecurity: true, relforcerowsecurity: true });
  } finally {
    await db.$disconnect();
  }
});
