import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

// Janela PostgreSQL: tabelas TEMP da própria sessão; nenhuma tabela persistida é alterada.
test("T-47-DB: migração concede só leitura aos dois papéis globais, é aditiva e idempotente", async () => {
  assert.ok(process.env.DATABASE_URL, "exige o PostgreSQL descartável da janela");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("SET search_path TO pg_temp");
    await db.query(`
      CREATE TEMP TABLE permissions (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, key text UNIQUE NOT NULL, description text);
      CREATE TEMP TABLE roles (id text PRIMARY KEY, key text NOT NULL, tenant_id text);
      CREATE TEMP TABLE role_permissions (role_id text REFERENCES roles(id), permission_id integer REFERENCES permissions(id), UNIQUE(role_id, permission_id));
      INSERT INTO permissions(key) VALUES ('parties:read'), ('charging:read');
    `);
    for (const role of Object.keys(ROLE_PERMISSIONS)) {
      await db.query("INSERT INTO roles(id,key) VALUES ($1,$1)", [role]);
      await db.query("INSERT INTO role_permissions SELECT $1,id FROM permissions WHERE key='parties:read'", [role]);
    }
    await db.query("INSERT INTO roles(id,key,tenant_id) VALUES ('custom-finance','finance','organization')");
    const sql = readFileSync(new URL("../prisma/migrations/20270120470100_finance_process_read/migration.sql", import.meta.url), "utf8");
    const grants = async () => (await db.query<{ role: string; permission: string }>(`
      SELECT r.id AS role, p.key AS permission FROM role_permissions rp
      JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
      ORDER BY r.id, p.key
    `)).rows;
    const before = await grants();
    await db.query(sql);
    const once = await grants();
    await db.query(sql);
    assert.deepEqual(await grants(), once, "segunda execução não duplica nem muda concessões");
    const expected = ["finance", "legacy_finance"].flatMap((role) =>
      ["charging:read", "impound:read", "screen:impound_charges"].map((permission) => ({ role, permission })),
    );
    const added = once.filter((row) => !before.some((old) => old.role === row.role && old.permission === row.permission));
    assert.deepEqual(added, expected.sort((a, b) => a.role.localeCompare(b.role) || a.permission.localeCompare(b.permission)));
    assert.ok(before.every((old) => once.some((row) => row.role === old.role && row.permission === old.permission)), "preserva toda concessão anterior");
  } finally {
    await db.end();
  }
});
