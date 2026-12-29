import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const migration = readFileSync(
  new URL("../prisma/migrations/20270110140100_grant_auction_pickup_report_export/migration.sql", import.meta.url),
  "utf8",
);
const statements = migration.replace(/^\s*--.*$/gm, "").split(";").map(sql => sql.trim()).filter(Boolean);

test("T-0606 · cada prefixo reverte e o deploy concede só aos três papéis globais", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  const writes = statements.slice(1, -1);
  assert.equal(writes.length, 2);

  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE roles (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, key text NOT NULL, tenant_id integer);
      CREATE TEMP TABLE permissions (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, key text UNIQUE NOT NULL, description text NOT NULL);
      CREATE TEMP TABLE role_permissions (
        role_id integer NOT NULL REFERENCES roles, permission_id integer NOT NULL REFERENCES permissions,
        PRIMARY KEY (role_id, permission_id)
      );
      INSERT INTO roles (key, tenant_id) VALUES
        ('super_admin', NULL), ('platform_admin', NULL), ('tenant_admin', NULL),
        ('manager', NULL), ('tenant_admin', 1);
    `);
    const grants = async () => (await db.query(`
      SELECT r.key, r.tenant_id
      FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = 'auction:pickup_report_export'
      ORDER BY r.key, r.tenant_id
    `)).rows;
    const expected = ["platform_admin", "super_admin", "tenant_admin"].map(key => ({ key, tenant_id: null }));

    for (let prefix = 1; prefix <= writes.length; prefix++) {
      await db.query("BEGIN");
      try {
        for (const statement of writes.slice(0, prefix)) await db.query(statement);
        assert.equal((await db.query("SELECT * FROM permissions")).rowCount, 1);
        assert.deepEqual(await grants(), prefix === 1 ? [] : expected);
      } finally {
        await db.query("ROLLBACK");
      }
      assert.equal((await db.query("SELECT * FROM permissions")).rowCount, 0);
      assert.deepEqual(await grants(), []);
    }

    for (let deployment = 0; deployment < 2; deployment++) {
      await db.query(migration);
      assert.equal((await db.query("SELECT * FROM permissions")).rowCount, 1);
      assert.deepEqual(await grants(), expected);
    }
  } finally {
    await db.end();
  }
});
