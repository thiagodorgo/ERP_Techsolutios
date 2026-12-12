import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// B-LEG-M01-11 (fatia 11a) — drill da migração que provisiona `impound:read_dashboard` no banco.
// Sem banco: a forma do arquivo (transacional, aditivo, idempotente) e os 10 papéis GLOBAIS que ela nomeia.
// Com DATABASE_URL: a chave existe e está concedida aos papéis globais nomeados (roles.tenant_id IS NULL) —
// é o que pega a mutação do predicado (`IS NULL` → `IS NOT NULL`) e a revogação do grant.
const MIGRATION_NAME = "20261212100000_patios_dashboard_read_grants";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "impound:read_dashboard";
const NAMED_ROLES = [
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_release_operator",
  "legacy_unit_authority_manager",
  "legacy_unit_manager",
  "legacy_yard_operator",
  "legacy_yard_supervisor",
  "platform_admin",
  "super_admin",
  "tenant_admin",
];
// Num banco recém-migrado, os administradores (platform_admin/super_admin/tenant_admin) ainda não existem como
// papel GLOBAL: nascem no provisionamento posterior (mesma nota do drill da tela Perfis de acesso). Por isso a
// conferência de grants reais exige os 7 perfis principais do sistema antigo, e o arquivo nomeia os 10.
const GLOBAL_ROLES = [
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_release_operator",
  "legacy_unit_authority_manager",
  "legacy_unit_manager",
  "legacy_yard_operator",
  "legacy_yard_supervisor",
];

test("B-LEG-M01-11: migração de grants é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, new RegExp(PERMISSION.replace(".", "\\.")));
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  const named = [...sql.slice(sql.indexOf("r.key IN (")).matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(named, NAMED_ROLES, "papéis nomeados na migração");
});

test("B-LEG-M01-11: catálogo aplicado contém a chave, concedida aos papéis globais nomeados", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const rows = await db.$queryRawUnsafe<Array<{ key: string }>>(
      "SELECT key FROM permissions WHERE key = $1",
      PERMISSION,
    );
    assert.deepEqual(rows, [{ key: PERMISSION }]);

    const globalGrants = await db.$queryRawUnsafe<Array<{ key: string }>>(
      `SELECT r.key
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = $1 AND r.tenant_id IS NULL AND r.key = ANY($2::text[])
        ORDER BY r.key`,
      PERMISSION,
      GLOBAL_ROLES,
    );
    assert.deepEqual(
      globalGrants.map((row) => row.key),
      GLOBAL_ROLES,
      "perfis principais do sistema antigo têm a chave da tela no papel global",
    );
  } finally {
    await db.$disconnect();
  }
});