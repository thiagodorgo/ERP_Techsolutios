import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { Client } from "pg";

import { LEGACY_ACCESS_ROLE_KEYS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const table = "legacy_user_reconciliations";
const temporaryTable = `pg_temp.${table}`;
const suffix = "_legacy_user_permission_mapping";

function migrationStatements(): string[] {
  const directories = readdirSync(migrations).filter((name) => name.endsWith(suffix));
  assert.equal(directories.length, 1, "deve existir uma única migração D6");
  const sql = readFileSync(new URL(`${directories[0]}/migration.sql`, migrations), "utf8");
  return sql.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(";").map((statement) => statement.trim()).filter(Boolean);
}

async function withPreviousTable(run: (db: Client) => Promise<void>): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "use um Postgres descartável ou o backend-postgres do CI");
  const db = new Client({ connectionString, statement_timeout: 15_000 });
  await db.connect();
  try {
    // Isola o DDL e a linha sintética dos objetos persistentes do banco de teste.
    const initialSql = readFileSync(new URL(
      "20261201180000_add_legacy_user_reconciliation/migration.sql", migrations,
    ), "utf8");
    const create = initialSql.match(/CREATE TABLE "legacy_user_reconciliations" \([\s\S]+?\n\);/)?.[0];
    assert.ok(create, "DDL original da tabela de reconciliação");
    await db.query("SET search_path TO pg_temp");
    await db.query(create.replace("CREATE TABLE", "CREATE TEMP TABLE"));
    await db.query(`
      INSERT INTO ${temporaryTable} (
        tenant_id, source_system, source_table, source_key, status, reason, next_action,
        cutoff_at, business_timezone, historical_record_id, import_batch_id
      ) VALUES (
        gen_random_uuid(), 'legado', 'usuarios', 'd6-fixture', 'identity_pending',
        'revisao', 'revisar', '2026-12-01T15:00:00Z', 'America/Sao_Paulo',
        gen_random_uuid(), gen_random_uuid()
      )
    `);
    await run(db);
  } finally {
    await db.end();
  }
}

async function readRow(db: Client): Promise<Record<string, unknown>> {
  const { rows } = await db.query<{ data: Record<string, unknown> }>(
    `SELECT to_jsonb(r) AS data FROM ${temporaryTable} AS r`,
  );
  assert.equal(rows.length, 1);
  return rows[0]!.data;
}

async function checkDefinitions(db: Client, relation: string): Promise<Record<string, string>> {
  const { rows } = await db.query<{ name: string; definition: string }>(`
    SELECT conname AS name, pg_get_constraintdef(oid, false) AS definition
      FROM pg_constraint
     WHERE conrelid = $1::regclass AND contype = 'c'
  `, [relation]);
  return Object.fromEntries(rows.map(({ name, definition }) => [name, definition.replace(/\s+/g, " ").trim()]));
}

async function columnNames(db: Client): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(`
    SELECT attname AS name FROM pg_attribute
     WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
     ORDER BY attnum
  `, [temporaryTable]);
  return rows.map(({ name }) => name);
}

test("B-LEG-M11-09 T-07: banco recusa tenant_admin e papel em conta pendente", async () => {
  const statements = migrationStatements();
  await withPreviousTable(async (db) => {
    const previous = await readRow(db);
    const previousChecks = await checkDefinitions(db, temporaryTable);
    for (const statement of statements) await db.query(statement);

    assert.deepEqual(await readRow(db), {
      ...previous,
      legacy_profile_key: null,
      permission_mapping_version: null,
      permission_mapping_issue: null,
      mapped_role_keys: [],
      mapped_permission_keys: [],
      withheld_capabilities: [],
    }, "a linha anterior mantém todos os dados e recebe os defaults novos");

    const checks = [
      ["mapped_roles", "mapped_role_keys = ARRAY['tenant_admin'], permission_mapping_version = 'v1'"],
      ["mapped_permissions", "mapped_permission_keys = ARRAY['financial_titles:create'], permission_mapping_version = 'v1'"],
      ["withheld", "withheld_capabilities = ARRAY['F99']"],
      ["mapping_coherence", "mapped_role_keys = ARRAY['legacy_consultation'], permission_mapping_version = 'v1', status = 'permission_pending'"],
      ["mapping_coherence", "mapped_role_keys = ARRAY['legacy_consultation'], permission_mapping_version = NULL"],
    ];
    for (const [name, assignment] of checks) {
      const constraint = `${table}_${name}_chk`;
      await assert.rejects(db.query(`UPDATE ${temporaryTable} SET ${assignment}`), {
        code: "23514",
        constraint,
      }, `${assignment} deve falhar com 23514 em ${constraint}`);
    }

    const valid = await db.query(`
      UPDATE ${temporaryTable}
         SET legacy_profile_key = 'perfil-sintetico', permission_mapping_version = 'v1',
             mapped_role_keys = ARRAY['legacy_consultation'],
             mapped_permission_keys = ARRAY['financial_payables:read'],
             withheld_capabilities = ARRAY['F10', 'F11']
    `);
    assert.equal(valid.rowCount, 1);

    // Deparse das duas definições no mesmo servidor preserva a estrutura do predicado.
    const roleKeys = LEGACY_ACCESS_ROLE_KEYS.map((key) => `'${key}'`).join(", ");
    await db.query(`
      CREATE TEMP TABLE d6_expected (
        status text, permission_mapping_version text, permission_mapping_issue text,
        mapped_role_keys text[], mapped_permission_keys text[], withheld_capabilities text[],
        CONSTRAINT legacy_user_reconciliations_mapping_issue_chk CHECK (
          permission_mapping_issue IS NULL OR permission_mapping_issue IN (
            'map_missing', 'map_not_validated', 'legacy_profile_missing', 'legacy_profile_unmapped',
            'authority_portal_only', 'mapping_row_mismatch'
          )
        ),
        CONSTRAINT legacy_user_reconciliations_mapped_roles_chk CHECK (
          mapped_role_keys <@ ARRAY[${roleKeys}]::text[]
        ),
        CONSTRAINT legacy_user_reconciliations_mapping_coherence_chk CHECK (
          (cardinality(mapped_role_keys) = 0 AND cardinality(mapped_permission_keys) = 0)
          OR (permission_mapping_version IS NOT NULL AND permission_mapping_issue IS NULL AND status <> 'permission_pending')
        ),
        CONSTRAINT legacy_user_reconciliations_mapped_permissions_chk CHECK (
          mapped_permission_keys <@ ARRAY[
            'financial_payables:read', 'financial_payables:create', 'financial_payables:update',
            'suppliers:read', 'suppliers:create', 'suppliers:update'
          ]::text[]
        ),
        CONSTRAINT legacy_user_reconciliations_withheld_chk CHECK (
          withheld_capabilities <@ ARRAY['F10', 'F11']::text[]
        )
      )
    `);
    assert.deepEqual(await checkDefinitions(db, temporaryTable), {
      ...previousChecks,
      ...await checkDefinitions(db, "pg_temp.d6_expected"),
    });
  });
});

test("B-LEG-M11-09 T-08: estrutura da migração contém uma transação de 11 alterações", () => {
  const statements = migrationStatements();
  assert.deepEqual([statements[0], statements.at(-1), statements.length], ["BEGIN", "COMMIT", 13]);
  const body = statements.slice(1, -1);
  assert.ok(body.slice(0, 6).every((statement) =>
    statement.startsWith(`ALTER TABLE "${table}" ADD COLUMN `),
  ));
  assert.ok(body.slice(6).every((statement) =>
    statement.startsWith(`ALTER TABLE "${table}" ADD CONSTRAINT `) && statement.includes(" CHECK ("),
  ));
});

test("B-LEG-M11-09 T-08: todo prefixo falho da migração reverte colunas e constraints", async () => {
  const statements = migrationStatements();
  const beginCount = Number(statements[0] === "BEGIN");
  await withPreviousTable(async (db) => {
    const previousColumns = await columnNames(db);
    const previousChecks = await checkDefinitions(db, temporaryTable);
    const previous = await readRow(db);
    for (let prefix = 1; prefix <= 10; prefix += 1) {
      try {
        for (const statement of statements.slice(0, beginCount + prefix)) await db.query(statement);
        await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      } finally {
        await db.query("ROLLBACK");
      }
      assert.deepEqual(await columnNames(db), previousColumns, `colunas após prefixo ${prefix}`);
      assert.deepEqual(await checkDefinitions(db, temporaryTable), previousChecks, `CHECKs após prefixo ${prefix}`);
      assert.deepEqual(await readRow(db), previous, `linha após prefixo ${prefix}`);
    }
  });
});
