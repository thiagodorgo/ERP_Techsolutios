import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

const MIGRATION = "20261204110000_add_legacy_archive_screens";
const SCREEN_KEYS = [
  "screen:tenant.legacyArchive",
  "screen:tenant.legacyArchiveAccessLog",
  "screen:tenant.legacyArchiveMedia",
  "screen:tenant.legacyHolds",
] as const;
// Papéis globais que a migração libera (lista do próprio SQL, conferida aqui por igualdade de conjunto).
const GRANTED_ROLES = [
  "super_admin", "platform_admin", "tenant_admin",
  "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator",
  "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_finance",
] as const;

const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(({ prisma }) => prisma as PrismaClient));
}

function readMigrationSql(): string {
  return readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
}

test(`${MIGRATION}: versiona as 4 chaves de tela do M14-08 e só insere/allow (sem revogar outra chave)`, () => {
  const sql = readMigrationSql();
  assert.match(sql, /^BEGIN;$/m);
  assert.match(sql, /^COMMIT;$/m);
  for (const key of SCREEN_KEYS) assert.ok(sql.includes(`'${key}'`), `migração provisiona ${key}`);
  assert.doesNotMatch(sql, /DELETE FROM|DROP TABLE|TRUNCATE/);
});

if (!connectionString) {
  test(`${MIGRATION}: drill exige DATABASE_URL`, { skip: "O drill roda no job backend-postgres." });
} else {
  test(`${MIGRATION}: as 4 chaves existem e o tenant_admin recebe o allow de tela`, async () => {
    // A própria suíte provisiona o RBAC global que usa: o job `backend` só roda `prisma migrate deploy`
    // (sem seed), então `tenant_admin` global não existe no banco do job e o allow da migração/anexo do
    // catálogo fica sem papel para pendurar. Mesmo padrão de `bapporg2s_concessao-db` — provision-rbac é
    // idempotente e lockado, então rodar aqui não colide com outra suíte.
    const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "provision-rbac.ts")], {
      cwd: ROOT,
      env: { ...process.env },
      stdio: "pipe",
      timeout: 900_000,
    });
    const db = await getPrisma();
    // P-730-JUNTA (C3-6): a consulta antiga só olhava chaves que EXISTEM e não estão liberadas; se a migração
    // inserisse outra chave, a lista vinha vazia e o teste passava. Agora cada chave tem de existir E estar
    // liberada ao tenant_admin global.
    const rows = await db.$queryRawUnsafe<Array<{ key: string; granted: boolean }>>(`
      SELECT p.key,
             EXISTS (
               SELECT 1 FROM role_permissions rp
                 JOIN roles r ON r.id = rp.role_id
                WHERE rp.permission_id = p.id AND r.key = 'tenant_admin' AND r.tenant_id IS NULL
             ) AS granted
        FROM permissions p
       WHERE p.key = ANY(string_to_array('${[...SCREEN_KEYS].join(",")}', ','))
       ORDER BY p.key`);
    assert.deepEqual([...rows].sort((a, b) => (a.key < b.key ? -1 : 1)), [...SCREEN_KEYS].sort().map((key) => ({ key, granted: true })));
  });

  test(`${MIGRATION}: drill — a chave inserida é a mesma chave liberada, a cada papel da lista e só a eles`, async () => {
    const sql = readMigrationSql();
    const { Client } = await import("pg");
    const client = new Client({ connectionString });
    await client.connect();
    try {
      // Tabelas temporárias com o nome das reais: `pg_temp` vem antes de `public` no search_path, então a
      // migração REAL roda sobre um catálogo vazio montado aqui. Sem nenhuma chave pré-existente, a liberação
      // só acha o que a própria migração inseriu: chave inserida ≠ chave liberada fica visível (P-730-JUNTA C3-6).
      await client.query(`CREATE TEMP TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL, tenant_id uuid)`);
      await client.query(`CREATE TEMP TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL UNIQUE, description text)`);
      await client.query(`CREATE TEMP TABLE role_permissions (role_id uuid NOT NULL, permission_id uuid NOT NULL, PRIMARY KEY (role_id, permission_id))`);
      for (const key of [...GRANTED_ROLES, "operator", "manager"]) {
        await client.query(`INSERT INTO roles (key, tenant_id) VALUES ($1, NULL), ($1, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')`, [key]);
      }
      await client.query(sql);
      await client.query(sql);

      const inserted = await client.query<{ key: string }>(`SELECT key FROM permissions ORDER BY key`);
      assert.deepEqual(inserted.rows.map((row) => row.key).sort(), [...SCREEN_KEYS].sort(), "a migração insere exatamente as 4 chaves");

      const grants = await client.query<{ role: string; scope: string; keys: string[] }>(`
        SELECT r.key AS role,
               CASE WHEN r.tenant_id IS NULL THEN 'global' ELSE 'org' END AS scope,
               coalesce(array_agg(p.key ORDER BY p.key) FILTER (WHERE p.key IS NOT NULL), '{}') AS keys
          FROM roles r
          LEFT JOIN role_permissions rp ON rp.role_id = r.id
          LEFT JOIN permissions p ON p.id = rp.permission_id
         GROUP BY r.key, r.tenant_id
         ORDER BY r.key, scope`);
      const byRoleScope = (a: { role: string; scope: string }, b: { role: string; scope: string }) =>
        a.role === b.role ? (a.scope < b.scope ? -1 : 1) : a.role < b.role ? -1 : 1;
      const expected = [...GRANTED_ROLES, "operator", "manager"]
        .flatMap((role) => [
          { role, scope: "global", keys: (GRANTED_ROLES as readonly string[]).includes(role) ? [...SCREEN_KEYS].sort() : [] },
          { role, scope: "org", keys: [] as string[] },
        ])
        .sort(byRoleScope);
      assert.deepEqual([...grants.rows].sort(byRoleScope), expected, "cada papel global da lista recebe as 4 chaves; papel de organização e fora da lista, nenhuma");
    } finally {
      await client.end();
    }
  });
}
