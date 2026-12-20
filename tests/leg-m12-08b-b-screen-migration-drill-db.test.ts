import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261220064000_grant_financial_classifications_screen";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:registry.financialClassifications";
const ROLES = [
  "super_admin",
  "platform_admin",
  "tenant_admin",
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_finance",
] as const;

test("T-B1-db migração da tela é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, new RegExp(PERMISSION.replace(".", "\\.")));
  assert.match(sql, new RegExp(`AND p\\.key = '${PERMISSION.replace(".", "\\.")}'`));
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  for (const role of ROLES) assert.match(sql, new RegExp(`'${role}'`));
});

test("T-B1-db migrate deploy concede os mesmos papéis globais do precedente sem duplicar", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const sql = await readFile(MIGRATION_URL, "utf8");
    await db.$executeRawUnsafe(sql);
    await db.$executeRawUnsafe(sql);
    const existingRoles = await db.$queryRawUnsafe<Array<{ key: string }>>(
      "SELECT key FROM roles WHERE tenant_id IS NULL ORDER BY key",
    );
    const expected = existingRoles.map((row) => row.key).filter((key) => ROLES.includes(key as typeof ROLES[number]));
    const rows = await db.$queryRawUnsafe<Array<{ key: string }>>(
      `SELECT r.key
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = $1 AND r.tenant_id IS NULL
        ORDER BY r.key`,
      PERMISSION,
    );
    assert.deepEqual(rows.map((row) => row.key), expected);
    assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
  } finally {
    await db.$disconnect();
  }
});
