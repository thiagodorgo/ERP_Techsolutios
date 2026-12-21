import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = new URL(
  "../prisma/migrations/20261220200000_m14_projetor_legacy_import_run_tenant_admin/migration.sql",
  import.meta.url,
);

test("M14-PROJ-M01 T-14: grant persistente é transacional, exato e idempotente", async () => {
  const sql = (await readFile(migration, "utf8")).replaceAll("\r\n", "\n").trim();
  const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n").trim();
  assert.equal(executable.split(/\s+/)[0], "BEGIN;");
  assert.equal(executable.slice(-7), "COMMIT;");
  assert.match(executable, /AND r\.key = 'tenant_admin'/);
  assert.match(executable, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(executable, /(?:DELETE|TRUNCATE|DROP)\s/i);

  if (!process.env.DATABASE_URL) return;
  const { Client } = await import("pg");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query(`CREATE TEMP TABLE roles (id uuid PRIMARY KEY, key text NOT NULL, tenant_id uuid)`);
    await db.query(`CREATE TEMP TABLE permissions (id uuid PRIMARY KEY, key text NOT NULL UNIQUE)`);
    await db.query(`CREATE TEMP TABLE role_permissions (role_id uuid NOT NULL, permission_id uuid NOT NULL, PRIMARY KEY (role_id, permission_id))`);
    await db.query(`INSERT INTO permissions VALUES ('00000000-0000-0000-0000-000000000001', 'platform:legacy-import:run')`);
    const roles = ["tenant_admin", "operator", "manager", "finance", "auditor", "field_technician", "super_admin", "platform_admin"];
    for (const [index, role] of roles.entries()) {
      await db.query(`INSERT INTO roles VALUES ($1, $2, NULL), ($3, $2, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')`, [
        `10000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
        role,
        `20000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
      ]);
    }
    await db.query(sql);
    await db.query(sql);
    const result = await db.query<{ key: string; count: string }>(
      `SELECT r.key, count(*)::text AS count FROM role_permissions rp JOIN roles r ON r.id=rp.role_id GROUP BY r.key ORDER BY r.key`,
    );
    assert.deepEqual(result.rows, [{ key: "tenant_admin", count: "2" }]);
  } finally {
    await db.end();
  }
});
