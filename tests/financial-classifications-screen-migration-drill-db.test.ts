import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { grantStatements } from "./helpers/migration-grant-statements.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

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
    // O job `backend` só roda `prisma migrate deploy` (sem seed): os papéis globais do grant não existem.
    // `platform_admin` não é semeado (outras suítes afirmam zero linha global dele): só é cobrado se existir.
    const seeded = ROLES.filter((role) => role !== "platform_admin");
    for (const key of seeded) {
      await ensureSharedGlobalRole(db, { key });
    }
    await db.$transaction(grantStatements(MIGRATION_NAME).map((statement) => db.$executeRawUnsafe(statement)));

    // UMA consulta só (um instantâneo): duas leituras separadas corriam com o papel criado por outro arquivo.
    const rows = await db.$queryRawUnsafe<Array<{ role: string; granted: boolean }>>(
      `SELECT r.key AS role,
              EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                       WHERE rp.role_id = r.id AND p.key = $1) AS granted
         FROM roles r
        WHERE r.tenant_id IS NULL
        ORDER BY r.key`,
      PERMISSION,
    );
    const granted = rows.filter((row) => row.granted).map((row) => row.role);
    const existing = rows.filter((row) => (ROLES as readonly string[]).includes(row.role)).map((row) => row.role);
    assert.deepEqual(granted, existing);
    for (const role of seeded) assert.ok(granted.includes(role), `grant ausente: ${role}`);
  } finally {
    await db.$disconnect();
  }
});
