import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { DEFAULT_ROLES, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const EXIT = "impound:yard_exit_checklist_execute";
const HOLDERS = DEFAULT_ROLES.filter((role) => ROLE_PERMISSIONS[role].includes(EXIT)).sort();
const WEB_MIGRATION = "20270114100000_grant_yard_exit_checklist_web";
const MIGRATION = "20270116140000_grant_yard_exit_checklist_admin_supervisor";
const readMigration = (name: string): string =>
  readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const connectionString = process.env.DATABASE_URL?.trim();

test("as migrações concedem a saída exatamente aos perfis do catálogo", () => {
  const sql = readMigration(MIGRATION);
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  const executable = sql.replace(/^\s*--[^\n]*$/gm, "");
  const list = executable.match(/r\.tenant_id IS NULL\s+AND r\.key IN \(([^)]*)\)/);
  assert.ok(list, "só papéis globais, enumerados");
  assert.match(executable, new RegExp(`AND p\\.key = '${EXIT}'`));
  assert.match(executable, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  const granted = [...list[1]!.matchAll(/'([^']+)'/g)].map(([, role]) => role);
  assert.match(readMigration(WEB_MIGRATION), /r\.key = 'legacy_yard_operator'/);
  assert.deepEqual([...granted, "legacy_yard_operator"].sort(), HOLDERS as string[]);
});

test("(-db) a migração grava os dois perfis globais, não toca papel próprio e pode repetir", {
  skip: connectionString ? false : "DATABASE_URL do PostgreSQL de teste é necessária",
}, async () => {
  const db = new Client({ connectionString, statement_timeout: 15_000 });
  await db.connect();
  try {
    // Tabelas temporárias da sessão: a migração real roda sem tocar o catálogo compartilhado.
    await db.query(`
      SET search_path TO pg_temp;
      CREATE TEMP TABLE roles (LIKE public.roles INCLUDING ALL);
      CREATE TEMP TABLE permissions (LIKE public.permissions INCLUDING ALL);
      CREATE TEMP TABLE role_permissions (LIKE public.role_permissions INCLUDING ALL);
    `);
    await db.query(`
      INSERT INTO roles (key, name, scope)
      SELECT key, key, 'tenant' FROM unnest($1::text[]) AS seed(key)
    `, [[...DEFAULT_ROLES]]);
    await db.query("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'tenant_admin', 'Próprio', 'tenant')", [randomUUID()]);
    const read = async () => (await db.query(`
      SELECT r.key AS role, r.tenant_id AS "tenantId", p.key AS permission
      FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      ORDER BY r.key COLLATE "C"
    `)).rows;
    const expected = HOLDERS.map((role) => ({ role, tenantId: null, permission: EXIT }));
    await db.query(readMigration(WEB_MIGRATION));
    for (let run = 0; run < 2; run += 1) {
      await db.query(readMigration(MIGRATION));
      assert.deepEqual(await read(), expected);
    }
  } finally {
    await db.end();
  }
});
