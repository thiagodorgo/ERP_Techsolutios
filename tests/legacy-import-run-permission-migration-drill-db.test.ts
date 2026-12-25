import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { grantStatements, provisionMigrationGrants } from "./helpers/migration-grant-statements.js";

const MIGRATION_NAME = "20261201180000_grant_legacy_import_run_permission";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "platform:legacy-import:run";

test("B-LEG-M14-05 M1: migração é transacional e concede execução somente a super_admin", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.equal(sql.includes(`('${PERMISSION}'`), true);
  assert.match(sql, /r\.key = 'super_admin'/);
  for (const role of ["platform_admin", "tenant_admin", "manager", "operator"]) {
    assert.equal(sql.includes(`r.key = '${role}'`), false);
  }
  assert.match(sql, /\nCOMMIT;\s*$/);
});

test("B-LEG-M14-05 M2: catálogo PostgreSQL aplicado preserva o grant exclusivo", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    await provisionMigrationGrants(db, ["super_admin", "tenant_admin", "manager", "operator"], grantStatements(MIGRATION_NAME));
    const rows = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key = $1 AND r.tenant_id IS NULL ORDER BY 1`,
      PERMISSION,
    );
    assert.deepEqual(rows.map((row) => row.role), ["super_admin"]);
  } finally {
    await db.$disconnect();
  }
});
