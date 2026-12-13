import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// B-LEG-M13-02 (T-D8) — drill da migração que provisiona as duas chaves de tela dos relatórios de
// movimentação de processos e de remoções/guarda. Sem banco: a forma do arquivo (transacional, aditivo,
// idempotente) e os 13 papéis que ela nomeia. Com `DATABASE_URL`: as duas chaves existem e estão
// concedidas aos papéis GLOBAIS (`roles.tenant_id IS NULL`) nomeados na migração — é o que pega a
// mutação do predicado (`IS NULL` → `IS NOT NULL`).
const MIGRATION_NAME = "20261211210000_grant_reports_movement_screens";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSIONS = ["screen:reports.processMovements", "screen:reports.removals"] as const;
const GLOBAL_ROLES = [
  "super_admin",
  "platform_admin",
  "tenant_admin",
  "manager",
  "operator",
  "auditor",
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_release_operator",
] as const;

test("M13-02 T-D8: migração das chaves de tela é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  for (const permission of PERMISSIONS) assert.match(sql, new RegExp(permission.replace(".", "\\.")));
  assert.equal((sql.match(/ON CONFLICT \(key\) DO NOTHING;/g) ?? []).length, 2);
  assert.equal((sql.match(/ON CONFLICT \(role_id, permission_id\) DO NOTHING;/g) ?? []).length, 1);
  assert.match(sql, /WHERE r\.tenant_id IS NULL/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  const block = sql.match(/r\.key IN \(([\s\S]*?)\)\s*\n\s*AND p\.key IN/);
  assert.ok(block, "bloco de papéis da migração");
  const named = [...block![1]!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(named, [...GLOBAL_ROLES].sort(), "papéis nomeados na migração");
});

test("M13-02 T-D8: catálogo aplicado concede as duas chaves a cada papel global, um a um", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const permissionRows = await db.$queryRawUnsafe<Array<{ key: string }>>(
      "SELECT key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key",
      [...PERMISSIONS],
    );
    assert.deepEqual(permissionRows.map((row) => row.key), [...PERMISSIONS].sort());

    const legacyPrincipals = GLOBAL_ROLES.filter((role) => role.startsWith("legacy_"));
    assert.equal(legacyPrincipals.length, 7);

    const grants = await db.$queryRawUnsafe<Array<{ role_key: string; permission_key: string }>>(
      `SELECT r.key AS role_key, p.key AS permission_key
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = ANY($1::text[]) AND r.tenant_id IS NULL AND r.key = ANY($2::text[])
        ORDER BY r.key, p.key`,
      [...PERMISSIONS],
      [...legacyPrincipals],
    );
    assert.equal(grants.length, legacyPrincipals.length * PERMISSIONS.length);
    for (const role of legacyPrincipals) {
      for (const permission of PERMISSIONS) {
        assert.ok(
          grants.some((grant) => grant.role_key === role && grant.permission_key === permission),
          `${role} sem ${permission}`,
        );
      }
    }
  } finally {
    await db.$disconnect();
  }
});
