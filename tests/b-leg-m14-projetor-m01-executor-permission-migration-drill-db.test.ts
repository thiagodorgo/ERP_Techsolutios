import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = new URL(
  "../prisma/migrations/20261221200000_m14_projetor_legacy_import_run_tenant_admin/migration.sql",
  import.meta.url,
);

// Texto executável inteiro (sem comentários), comparado por igualdade: o predicado do vínculo é conferido
// por inteiro, nunca por regex parcial (C-14).
const EXPECTED_EXECUTABLE = [
  "BEGIN;",
  "",
  "INSERT INTO permissions (key, description)",
  "VALUES",
  "  ('legacy_import:run', 'Executar a carga da migração do sistema antigo na própria organização, com auditoria do ator.')",
  "ON CONFLICT (key) DO NOTHING;",
  "",
  "INSERT INTO role_permissions (role_id, permission_id)",
  "SELECT r.id, p.id",
  "  FROM roles r",
  " CROSS JOIN permissions p",
  " WHERE p.key = 'legacy_import:run'",
  "   AND r.key = 'tenant_admin'",
  "ON CONFLICT (role_id, permission_id) DO NOTHING;",
  "",
  "COMMIT;",
].join("\n");

const ROLES = ["tenant_admin", "operator", "manager", "finance", "auditor", "field_technician", "super_admin", "platform_admin"];
const ORG_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

async function readMigration(): Promise<{ sql: string; executable: string }> {
  const sql = (await readFile(migration, "utf8")).replaceAll("\r\n", "\n").trim();
  const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n").trim();
  return { sql, executable };
}

test("M14-PROJ-M01 T-14′: grant persistente é transacional e o texto inteiro do vínculo é o autorizado", async () => {
  const { executable } = await readMigration();
  assert.equal(executable.split(/\s+/)[0], "BEGIN;");
  assert.equal(executable.slice(-7), "COMMIT;");
  assert.doesNotMatch(executable, /(?:DELETE|TRUNCATE|DROP)\s/i);
  assert.equal(executable, EXPECTED_EXECUTABLE);
});

if (!process.env.DATABASE_URL) {
  test("M14-PROJ-M01 T-14′ DB exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  test("M14-PROJ-M01 T-14′: no banco, só tenant_admin (global e da organização) recebe o vínculo; reaplicar não duplica; prefixo abortado não deixa identidade nem vínculo", async () => {
    const { sql } = await readMigration();
    const { Client } = await import("pg");
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      // Tabelas temporárias com o mesmo nome das reais: `pg_temp` vem antes de `public` no search_path, então a
      // migração REAL roda sobre um catálogo de papéis montado aqui (globais e de organização, sem vacuidade).
      await db.query(`CREATE TEMP TABLE roles (id uuid PRIMARY KEY, key text NOT NULL, tenant_id uuid)`);
      await db.query(`CREATE TEMP TABLE permissions (id uuid PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001', key text NOT NULL UNIQUE, description text NOT NULL)`);
      await db.query(`CREATE TEMP TABLE role_permissions (role_id uuid NOT NULL, permission_id uuid NOT NULL, PRIMARY KEY (role_id, permission_id))`);
      for (const [index, role] of ROLES.entries()) {
        await db.query(`INSERT INTO roles VALUES ($1, $2, NULL), ($3, $2, $4)`, [
          `10000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
          role,
          `20000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
          ORG_ID,
        ]);
      }
      const links = async (): Promise<Record<string, { global: number; org: number }>> => {
        const result = await db.query<{ key: string; global: number; org: number }>(
          `SELECT r.key,
                  count(rp.role_id) FILTER (WHERE r.tenant_id IS NULL)::int AS global,
                  count(rp.role_id) FILTER (WHERE r.tenant_id IS NOT NULL)::int AS org
             FROM roles r
             LEFT JOIN role_permissions rp ON rp.role_id = r.id
            GROUP BY r.key
            ORDER BY r.key`,
        );
        return Object.fromEntries(result.rows.map((row) => [row.key, { global: row.global, org: row.org }]));
      };
      const expected = Object.fromEntries(
        [...ROLES].sort().map((role) => [role, role === "tenant_admin" ? { global: 1, org: 1 } : { global: 0, org: 0 }]),
      );
      const none = Object.fromEntries([...ROLES].sort().map((role) => [role, { global: 0, org: 0 }]));
      const permissionCount = async (): Promise<number> => {
        const result = await db.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM permissions WHERE key = 'legacy_import:run'`,
        );
        return result.rows[0]?.count ?? 0;
      };

      // Prefixo abortado: BEGIN + corpo, sem o COMMIT, e então ROLLBACK — nenhum vínculo parcial.
      const body = sql.slice(sql.indexOf("BEGIN;") + "BEGIN;".length, sql.lastIndexOf("COMMIT;"));
      await db.query("BEGIN");
      await db.query(body);
      await db.query("ROLLBACK");
      assert.deepEqual(await links(), none, "prefixo abortado não deixa vínculo");
      assert.equal(await permissionCount(), 0, "prefixo abortado não deixa identidade");

      await db.query(sql);
      assert.equal(await permissionCount(), 1, "1ª aplicação cria a identidade uma vez");
      assert.deepEqual(await links(), expected, "1ª aplicação: só tenant_admin, global e da organização");
      await db.query(sql);
      assert.equal(await permissionCount(), 1, "reaplicação não duplica a identidade");
      assert.deepEqual(await links(), expected, "reaplicação não duplica nem alarga");
    } finally {
      await db.end();
    }
  });
}
