import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261219235900_grant_financial_classifications_screen";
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

test("[CA-06] migration da tela é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, new RegExp(PERMISSION.replace(".", "\\.")));
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  for (const role of ROLES) assert.match(sql, new RegExp(`'${role}'`));
});

test("[CA-06] catálogo aplicado contém a chave e os 11 grants", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const rows = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE r.tenant_id IS NULL AND p.key = $1
        ORDER BY r.key`,
      PERMISSION,
    );
    const existingRoles = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT key AS role FROM roles WHERE tenant_id IS NULL AND key = ANY($1::text[]) ORDER BY key`,
      [...ROLES],
    );
    assert.deepEqual(rows.map((row) => row.role).sort(), existingRoles.map((row) => row.role).sort());
  } finally {
    await db.$disconnect();
  }
});
