import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261204143000_grant_financial_institutions_screen";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:registry.financialInstitutions";

test("B-LEG-M12-07b: migração da tela é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, new RegExp(PERMISSION.replace(".", "\\.")));
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
});

test("B-LEG-M12-07b: catálogo aplicado contém a permissão da tela", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const rows = await db.$queryRawUnsafe<Array<{ key: string }>>(
      "SELECT key FROM permissions WHERE key = $1",
      PERMISSION,
    );
    assert.deepEqual(rows, [{ key: PERMISSION }]);
  } finally {
    await db.$disconnect();
  }
});
