import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const MIGRATION = "20261203020000_add_portal_custody_document_actions";
const sql = readFileSync(`prisma/migrations/${MIGRATION}/migration.sql`, "utf8");

test("B-LEG-M02-07A drill: migração é transacional e só alarga a allowlist de ações", () => {
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /CUSTODY_DOCUMENT_UPLOADED/);
  assert.match(sql, /CUSTODY_DOCUMENT_LISTED/);
  assert.match(sql, /CUSTODY_DOCUMENT_DOWNLOADED/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.doesNotMatch(sql, /(?:DROP TABLE|TRUNCATE|DELETE FROM)/i);
});

test("B-LEG-M02-07A drill DB: catálogo aplicado aceita as três ações sem path/bucket/key no esquema", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const checks = await db.$queryRawUnsafe<Array<{ definition: string }>>(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='portal_access_logs_action_chk'`,
    );
    assert.equal(checks.length, 1);
    for (const action of ["CUSTODY_DOCUMENT_UPLOADED", "CUSTODY_DOCUMENT_LISTED", "CUSTODY_DOCUMENT_DOWNLOADED"]) {
      assert.match(checks[0].definition, new RegExp(action));
    }
    const columns = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns WHERE table_name='portal_access_logs' AND column_name IN ('path','bucket','storage_key')`,
    );
    assert.deepEqual(columns, []);
  } finally {
    await db.$disconnect();
  }
});
