import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// B-LEG-M11-06b (T-8) — drill da migração que provisiona a chave da tela Perfis de acesso.
// Sem banco: a forma do arquivo (transacional, aditivo, idempotente) e os 11 papéis que ela nomeia. Com
// `DATABASE_URL`: a chave existe e está concedida aos papéis GLOBAIS (`roles.tenant_id IS NULL`) nomeados na migração
// — é o que pega a mutação do predicado (`IS NULL` → `IS NOT NULL`). Os 8 perfis principais do sistema antigo nascem
// como papel global por migração e têm de receber a chave sempre; os 3 administradores só existem como papel global
// depois do provisionamento de perfis, então num banco só migrado são 8 concessões e, depois dele, 11.
const MIGRATION_NAME = "20261205190000_grant_access_profiles_screen";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:tenant.accessProfiles";
const GLOBAL_ROLES = [
  "legacy_consultation",
  "legacy_finance",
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

test("B-LEG-M11-06b: migração da tela Perfis de acesso é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, new RegExp(PERMISSION.replace(".", "\.")));
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  const named = [...sql.slice(sql.indexOf("r.key IN (")).matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(named, GLOBAL_ROLES, "papéis nomeados na migração");
});

test("B-LEG-M11-06b: catálogo aplicado contém a chave da tela, concedida aos papéis globais do sistema antigo", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const rows = await db.$queryRawUnsafe<Array<{ key: string }>>(
      "SELECT key FROM permissions WHERE key = $1",
      PERMISSION,
    );
    assert.deepEqual(rows, [{ key: PERMISSION }]);

    // Uma consulta só: os papéis GLOBAIS nomeados na migração que têm a chave concedida.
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
    const granted = globalGrants.map((row) => row.key);
    const legacyPrincipals = GLOBAL_ROLES.filter((role) => role.startsWith("legacy_"));
    assert.equal(legacyPrincipals.length, 8);
    assert.deepEqual(
      legacyPrincipals.filter((role) => !granted.includes(role)),
      [],
      "perfis principais do sistema antigo sem a chave da tela no papel global",
    );
  } finally {
    await db.$disconnect();
  }
});
