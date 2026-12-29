import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { ALL_ADMIN_ROLES, DEFAULT_ROLES, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const MIGRATION_NAME = "20270111060000_grant_impound_receive_permission";
const MIGRATION = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const MIGRACAO_ANTERIOR = "20270111050200_add_legacy_cutover_preparation";
const RECEIVE = "impound:receive";
const RECEIVE_GRANTS = DEFAULT_ROLES
  .filter((role) => ROLE_PERMISSIONS[role].includes(RECEIVE))
  .sort();
const ABSENT_ROLE = "operator";
const TENANT_ID = "00000000-0000-4000-8000-000000000001";
const connectionString = process.env.DATABASE_URL?.trim();

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

test("M10-03d (estático): migração de concessão transacional, idempotente e exata", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.match(MIGRATION_NAME, /^\d{14}_grant_impound_receive_permission$/, "carimbo UTC de 14 dígitos + nome do bloco");
  assert.ok(MIGRATION_NAME.slice(0, 14) > MIGRACAO_ANTERIOR.slice(0, 14), `o carimbo vem depois de ${MIGRACAO_ANTERIOR}`);

  // Idempotência: as duas inserções convergem sem erro numa reaplicação.
  assert.match(sql, /INSERT INTO permissions \(key,\s*description\)[\s\S]*?ON CONFLICT \(key\) DO NOTHING/, "INSERT de permissions idempotente");
  assert.match(sql, /ON CONFLICT \(role_id,\s*permission_id\) DO NOTHING/, "grant de role_permissions idempotente");

  // Mede somente o INSERT executável. O comentário de rollback tem outra lista.
  const executableSql = sql.replace(/^\s*--[^\n]*$/gm, "");
  const roleList = executableSql.match(/r\.key IN \(([\s\S]*?)\)/);
  assert.ok(roleList, "o INSERT da migração enumera os papéis concedidos");
  const listed = [...roleList[1]!.matchAll(/'([^']+)'/g)].map(([, role]) => role).sort();
  assert.deepEqual(listed, RECEIVE_GRANTS, "o INSERT concede exatamente aos papéis do catálogo");

  for (const role of ALL_ADMIN_ROLES) {
    assert.ok(listed.includes(role), `a migração concede a ${role}`);
  }
  for (const role of ["field_technician", "technician"]) {
    assert.ok(!listed.includes(role), `a migração exclui ${role}`);
  }
  assert.match(executableSql, /WHERE r\.tenant_id IS NULL\s+AND r\.key IN/, "somente papéis globais");
  assert.match(executableSql, /VALUES \('impound:receive', '[^']+'\)/, "a permissão nasce com descrição");
  assert.match(executableSql, /AND p\.key = 'impound:receive'/, "os grants apontam para a permissão de recepção");

  // Runbook de descida manual — nunca automático.
  assert.match(sql, /^--[^\n]*\bROLLBACK \(manual, nunca automático\):/m, "runbook de descida presente");
  assert.doesNotMatch(sql, /\bDROP\s+(TABLE|TRIGGER|ROLE)\b/i, "sem DDL destrutiva na migração");
});

type GrantRow = {
  readonly role: string;
  readonly tenantId: string | null;
  readonly permission: string;
  readonly grantId: string;
  readonly permissionId: string;
};

test("M10-03d (-db): aplica a migração real com papéis preexistentes, papel ausente e replay", {
  skip: connectionString ? false : "DATABASE_URL do PostgreSQL de teste é necessária",
}, async () => {
  const db = new Client({ connectionString, statement_timeout: 15_000 });
  await db.connect();
  try {
    // Clona o schema migrado e mantém a transação original do arquivo.
    // O search_path e as FKs locais isolam a migração do catálogo compartilhado.
    await db.query(`
      SET search_path TO pg_temp;
      CREATE TEMP TABLE tenants (LIKE public.tenants INCLUDING ALL);
      CREATE TEMP TABLE roles (LIKE public.roles INCLUDING ALL);
      CREATE TEMP TABLE permissions (LIKE public.permissions INCLUDING ALL);
      CREATE TEMP TABLE role_permissions (LIKE public.role_permissions INCLUDING ALL);
      ALTER TABLE roles ADD FOREIGN KEY (tenant_id) REFERENCES tenants (id);
      ALTER TABLE role_permissions ADD FOREIGN KEY (role_id) REFERENCES roles (id);
      ALTER TABLE role_permissions ADD FOREIGN KEY (permission_id) REFERENCES permissions (id);
    `);
    await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, 'Drill Recepção', 'drill-recepcao')", [TENANT_ID]);
    await db.query(
      "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $2, 'tenant')",
      [TENANT_ID, ABSENT_ROLE],
    );
    const insertGlobalRoles = (roles: readonly string[]) => db.query(`
      INSERT INTO roles (key, name, scope)
      SELECT key, key, CASE WHEN starts_with(key, 'legacy_') THEN 'tenant' ELSE 'system' END
      FROM unnest($1::text[]) AS seed(key)
    `, [roles]);

    assert.ok(RECEIVE_GRANTS.includes(ABSENT_ROLE));
    await insertGlobalRoles(DEFAULT_ROLES.filter((role) => role !== ABSENT_ROLE));
    const sql = migrationSql();
    const readGrants = async () => (await db.query<GrantRow>(`
      SELECT r.key AS role, r.tenant_id AS "tenantId", p.key AS permission,
             rp.id AS "grantId", p.id AS "permissionId"
      FROM role_permissions rp
      JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id
      ORDER BY r.key COLLATE "C", r.tenant_id, p.key COLLATE "C"
    `)).rows;

    for (const expectedRoles of [
      RECEIVE_GRANTS.filter((role) => role !== ABSENT_ROLE),
      RECEIVE_GRANTS,
    ]) {
      if (expectedRoles.includes(ABSENT_ROLE)) await insertGlobalRoles([ABSENT_ROLE]);
      await db.query(sql);
      const first = await readGrants();
      assert.deepEqual(first.map(({ role, tenantId, permission }) => ({ role, tenantId, permission })),
        expectedRoles.map((role) => ({ role, tenantId: null, permission: RECEIVE })),
        "pares gravados coincidem com os papéis globais presentes no catálogo");
      assert.deepEqual((await db.query("SELECT key FROM permissions")).rows, [{ key: RECEIVE }]);

      await db.query(sql);
      assert.deepEqual(await readGrants(), first, "a segunda aplicação preserva os grants e seus IDs");
    }
  } finally {
    await db.end();
  }
});
