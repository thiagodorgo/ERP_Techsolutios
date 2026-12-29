import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { DEFAULT_ROLES, isAdminRole, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const MIGRATION_NAME = "20261214110000_add_impound_ficha_avaliacao_permission";
const MIGRATION = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const MIGRACAO_ANTERIOR = "20261214100000_add_intake_inspection_assessment_fields";
const FICHA = "screen:patios:processo:ficha-avaliacao";
const OPERATIONAL_GRANTS = DEFAULT_ROLES
  .filter((role) => !isAdminRole(role) && ROLE_PERMISSIONS[role].includes(FICHA))
  .sort();
const ABSENT_ROLE = "operator";
const TENANT_ID = "00000000-0000-4000-8000-000000000001";
const connectionString = process.env.DATABASE_URL?.trim();

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

test("EM-B01 (estático): migração de concessão transacional, idempotente, exata e sem tocar a herança dos admins", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.match(MIGRATION_NAME, /^\d{14}_add_impound_ficha_avaliacao_permission$/, "carimbo UTC de 14 dígitos + nome do bloco");
  assert.ok(MIGRATION_NAME.slice(0, 14) > MIGRACAO_ANTERIOR.slice(0, 14), `o carimbo vem depois de ${MIGRACAO_ANTERIOR}`);

  // Idempotência: as duas inserções convergem sem erro numa reaplicação.
  assert.match(sql, /INSERT INTO permissions \(key,\s*description\)[\s\S]*?ON CONFLICT \(key\) DO NOTHING/, "INSERT de permissions idempotente");
  assert.match(sql, /ON CONFLICT \(role_id,\s*permission_id\) DO NOTHING/, "grant de role_permissions idempotente");

  // Mede somente o INSERT executável. O comentário de rollback tem outra lista.
  const executableSql = sql.replace(/^\s*--[^\n]*$/gm, "");
  const roleList = executableSql.match(/r\.key IN \(([\s\S]*?)\)/);
  assert.ok(roleList, "o INSERT da migração enumera os papéis concedidos");
  const listed = [...roleList[1]!.matchAll(/'([^']+)'/g)].map(([, role]) => role).sort();
  assert.equal(OPERATIONAL_GRANTS.length, 7, "o catálogo contém os sete papéis operacionais");
  assert.deepEqual(listed, OPERATIONAL_GRANTS, "o INSERT concede exatamente aos papéis operacionais do catálogo");

  // O marcador que documenta a exceção da herança dos admins está presente (âncora da mutação M25).
  assert.match(sql, /EM_M0213_TENANT_ADMIN_LIBERADO/, "a migração declara que o admin da organização é liberado por herança");

  // A descrição da chave é informada.
  assert.match(sql, /Tela|Ficha de Avaliação|dossiê/i, "a permissão nasce com descrição em português");

  // Runbook de descida manual — nunca automático.
  assert.match(sql, /-- ROLLBACK/, "runbook de descida presente");
  assert.doesNotMatch(sql, /\bDROP\s+(TABLE|TRIGGER|ROLE)\b/i, "sem DDL destrutiva na migração");
});

type GrantRow = {
  readonly role: string;
  readonly tenantId: string | null;
  readonly permission: string;
  readonly grantId: string;
  readonly permissionId: string;
};

test("EM-B01 (-db): aplica a migração real com papéis preexistentes, papel ausente e replay", {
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
    await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, 'Drill Ficha', 'drill-ficha')", [TENANT_ID]);
    await db.query(
      "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $2, 'tenant')",
      [TENANT_ID, ABSENT_ROLE],
    );
    const insertGlobalRoles = (roles: readonly string[]) => db.query(`
      INSERT INTO roles (key, name, scope)
      SELECT key, key, CASE WHEN starts_with(key, 'legacy_') THEN 'tenant' ELSE 'system' END
      FROM unnest($1::text[]) AS seed(key)
    `, [roles]);

    assert.ok(OPERATIONAL_GRANTS.includes(ABSENT_ROLE));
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
      OPERATIONAL_GRANTS.filter((role) => role !== ABSENT_ROLE),
      OPERATIONAL_GRANTS,
    ]) {
      if (expectedRoles.includes(ABSENT_ROLE)) await insertGlobalRoles([ABSENT_ROLE]);
      await db.query(sql);
      const first = await readGrants();
      assert.deepEqual(first.map(({ role, tenantId, permission }) => ({ role, tenantId, permission })),
        expectedRoles.map((role) => ({ role, tenantId: null, permission: FICHA })),
        "pares gravados coincidem com os papéis operacionais globais presentes no catálogo");
      assert.deepEqual((await db.query("SELECT key FROM permissions")).rows, [{ key: FICHA }]);

      await db.query(sql);
      assert.deepEqual(await readGrants(), first, "a segunda aplicação preserva os grants e seus IDs");
    }
  } finally {
    await db.end();
  }
});
