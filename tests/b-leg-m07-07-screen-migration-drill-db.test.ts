import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { ROLE_PERMISSIONS, listRoleDefinitions } from "../src/modules/core-saas/permissions/catalog.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const MIGRATION_NAME = "20261205150000_grant_fiscal_documents_screen";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const SCREEN_KEY = "screen:finance.fiscalDocuments";
const EXPECTED_GRANTEES_DB = [
  "legacy_consultation",
  "legacy_finance",
  "legacy_management_consultation",
  "legacy_release_operator",
  "legacy_unit_authority_manager",
  "legacy_unit_manager",
  "legacy_yard_operator",
  "legacy_yard_supervisor",
  "super_admin",
  "tenant_admin",
];

async function migrationStatements(): Promise<string[]> {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--"))
    .join("\n").split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
    .filter((part) => part && !/^(BEGIN|COMMIT)$/i.test(part));
}

test("T-P1: migração fiscal é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, /'screen:finance\.fiscalDocuments'/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /\b(?:DROP|TRUNCATE|DELETE)\b/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
});

test("T-P4-b: platform_admin recebe a chave fiscal pelo catálogo sem linha persistida", () => {
  const definition = listRoleDefinitions().find((entry) => entry.role === "platform_admin");
  assert.ok(definition);
  assert.ok(definition.permissions.includes(SCREEN_KEY));
  assert.ok(ROLE_PERMISSIONS.platform_admin.includes(SCREEN_KEY));
});

// O job backend migra um banco vazio; só backend-postgres provisiona os papéis globais.
if (process.env.RBAC_DB_PARITY === "1") test("T-P4-a: banco concede a chave fiscal aos dez papéis persistidos exatos", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória no drill -db");
  const admin = createPrismaClient(url);
  const ephemeral = await createEphemeralRole(admin, url);
  const db = ephemeral.client;
  try {
    const posture = await db.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const permission = await db.$queryRawUnsafe<Array<{ key: string }>>(
      "SELECT key FROM permissions WHERE key = $1", SCREEN_KEY,
    );
    assert.deepEqual(permission, [{ key: SCREEN_KEY }]);

    // Só papéis GLOBAIS: outras suítes criam organizações com papéis próprios no banco compartilhado.
    const rows = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT DISTINCT r.key AS role FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE p.key = $1 AND r.tenant_id IS NULL AND r.key <> 'platform_admin' ORDER BY 1`, SCREEN_KEY,
    );
    assert.deepEqual(rows.map((row) => row.role), EXPECTED_GRANTEES_DB);
    const count = await db.$queryRawUnsafe<Array<{ total: number }>>(
      `SELECT COUNT(*)::int AS total FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE p.key = $1 AND r.tenant_id IS NULL AND r.key <> 'platform_admin'`, SCREEN_KEY,
    );
    assert.equal(count[0]?.total, 10, "concessões de screen:finance.fiscalDocuments duplicadas");

    const globalRoles = await db.$queryRawUnsafe<Array<{ key: string }>>(
      "SELECT key FROM roles WHERE tenant_id IS NULL AND key <> 'platform_admin' ORDER BY 1",
    );
    const allGlobal = globalRoles.map((row) => row.key);
    for (const role of EXPECTED_GRANTEES_DB) assert.ok(allGlobal.includes(role), `${role} sem linha global`);
    const nonGrantees = allGlobal.filter((role) => !rows.some((row) => row.role === role));
    assert.deepEqual(nonGrantees, allGlobal.filter((role) => !EXPECTED_GRANTEES_DB.includes(role)));
    assert.ok(nonGrantees.length > 0);

    const before = { roles: rows.map((row) => row.role), total: count[0]?.total };
    const statements = await migrationStatements();
    assert.equal(statements.length, 2);
    // A fixture copia somente os papéis já provisionados. A chave e os vínculos começam
    // vazios na transação, então nenhum seed do catálogo pode mascarar a migração.
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE TEMP TABLE roles (LIKE public.roles INCLUDING DEFAULTS INCLUDING INDEXES) ON COMMIT DROP`;
      await tx.$executeRaw`CREATE TEMP TABLE permissions (LIKE public.permissions INCLUDING DEFAULTS INCLUDING INDEXES) ON COMMIT DROP`;
      await tx.$executeRaw`CREATE TEMP TABLE role_permissions (LIKE public.role_permissions INCLUDING DEFAULTS INCLUDING INDEXES) ON COMMIT DROP`;
      await tx.$executeRaw`INSERT INTO pg_temp.roles SELECT * FROM public.roles WHERE tenant_id IS NULL AND key <> 'platform_admin'`;

      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      const fromMigration = await tx.$queryRaw<Array<{ role: string }>>`
        SELECT r.key AS role FROM pg_temp.role_permissions rp
        JOIN pg_temp.roles r ON r.id = rp.role_id
        JOIN pg_temp.permissions p ON p.id = rp.permission_id
        WHERE p.key = ${SCREEN_KEY} ORDER BY 1
      `;
      assert.deepEqual(fromMigration.map(({ role }) => role), EXPECTED_GRANTEES_DB, "dez concessões da migração, sem seed ou duplicatas");
    });
    const afterRows = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT DISTINCT r.key AS role FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE p.key = $1 AND r.tenant_id IS NULL AND r.key <> 'platform_admin' ORDER BY 1`, SCREEN_KEY,
    );
    const afterCount = await db.$queryRawUnsafe<Array<{ total: number }>>(
      `SELECT COUNT(*)::int AS total FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE p.key = $1 AND r.tenant_id IS NULL AND r.key <> 'platform_admin'`, SCREEN_KEY,
    );
    assert.deepEqual({ roles: afterRows.map((row) => row.role), total: afterCount[0]?.total }, before);
  } finally {
    await ephemeral.drop();
    await admin.$disconnect();
  }
});
