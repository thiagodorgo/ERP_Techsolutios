import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { DEFAULT_ROLES, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const migration = new URL(
  "../prisma/migrations/20270110140400_m04_07_finance_screen_permissions/migration.sql", import.meta.url,
);
const screens = [
  "screen:finance.accounts", "screen:finance.archive", "screen:finance.reconciliation", "screen:finance.statement",
] as const;
const roles = DEFAULT_ROLES.filter((role) => role !== "platform_admin");

test("T-07A-06: migração das telas financeiras aplica a matriz, reverte e aceita replay", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL deve apontar para o PostgreSQL de teste");
  const sql = await readFile(migration, "utf8");
  const statements = sql.replace(/^--.*$/gm, "").split(";").map((part) => part.trim()).filter(Boolean);
  assert.equal(statements.shift(), "BEGIN");
  assert.equal(statements.pop(), "COMMIT");
  assert.equal(statements.length, 2);

  const db = new Client({ connectionString });
  await db.connect();
  try {
    // Clona defaults, CHECKs e índices do schema migrado. A associação usa as FKs entre as tabelas locais.
    await db.query(`
      CREATE TEMP TABLE roles (LIKE public.roles INCLUDING ALL);
      CREATE TEMP TABLE permissions (LIKE public.permissions INCLUDING ALL);
      CREATE TEMP TABLE role_permissions (LIKE public.role_permissions INCLUDING ALL);
      ALTER TABLE role_permissions ADD FOREIGN KEY (role_id) REFERENCES pg_temp.roles (id);
      ALTER TABLE role_permissions ADD FOREIGN KEY (permission_id) REFERENCES pg_temp.permissions (id);
      INSERT INTO roles (tenant_id, key, name, scope)
        VALUES ('00000000-0000-4000-8000-000000000001', 'finance', 'Financeiro próprio', 'tenant');
      INSERT INTO permissions (key, description) VALUES ('financial_entries:read', 'Leitura preexistente');
      INSERT INTO role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM roles r CROSS JOIN permissions p;
    `);
    await db.query(
            "INSERT INTO roles (key, name, scope) SELECT key, key, CASE WHEN starts_with(key, 'legacy_') THEN 'tenant' ELSE 'system' END FROM unnest($1::text[]) AS r(key)",
      [roles],
    );
    const snapshot = async () => ({
      permissions: (await db.query("SELECT id, key, description FROM pg_temp.permissions ORDER BY key")).rows,
      grants: (await db.query(`
        SELECT r.key AS role, r.scope, p.key AS permission, rp.id
          FROM pg_temp.role_permissions rp JOIN pg_temp.roles r ON r.id = rp.role_id
          JOIN pg_temp.permissions p ON p.id = rp.permission_id
         ORDER BY r.key COLLATE "C", r.scope, p.key COLLATE "C"
      `)).rows,
    });
    const before = await snapshot();

    // Cada prefixo do bloco é revertido, inclusive depois de inserir as concessões.
    for (let length = 1; length <= statements.length; length++) {
      await db.query("BEGIN");
      for (const statement of statements.slice(0, length)) await db.query(statement);
      await db.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `volta depois do prefixo ${length}`);
    }

    await db.query(sql);
    const applied = await snapshot();
    assert.deepEqual(applied.permissions.filter((row) => row.key.startsWith("screen:")).map((row) => row.key), screens);
    assert.deepEqual(applied.permissions.filter((row) => !row.key.startsWith("screen:")), before.permissions);
    assert.deepEqual(applied.grants.filter((row) => !row.permission.startsWith("screen:")), before.grants);
    for (const screen of screens) {
      assert.deepEqual(
        applied.grants.filter((row) => row.permission === screen).map(({ role, scope }) => [role, scope]),
        roles.filter((role) => ROLE_PERMISSIONS[role].includes(screen)).sort().map((role) => [role, role.startsWith("legacy_") ? "tenant" : "system"]),
        screen,
      );
    }
    await db.query(sql);
    assert.deepEqual(await snapshot(), applied, "replay conserva os IDs e a matriz");

    // Volta do drill após o COMMIT: remove apenas as chaves que a ida criou, nas tabelas temporárias.
    const addedPermissionIds = applied.permissions
      .filter((row) => !before.permissions.some(({ id }) => id === row.id))
      .map(({ id }) => id);
    await db.query("BEGIN");
    await db.query("DELETE FROM pg_temp.role_permissions WHERE permission_id = ANY($1::uuid[])", [addedPermissionIds]);
    await db.query("DELETE FROM pg_temp.permissions WHERE id = ANY($1::uuid[])", [addedPermissionIds]);
    await db.query("COMMIT");
    assert.deepEqual(await snapshot(), before, "a volta preserva integralmente o estado preexistente");
  } finally {
    await db.end();
  }
});
