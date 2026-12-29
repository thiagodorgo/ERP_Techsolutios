import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";

test("F15 migrations preserve old prices, infer only known vehicle types and preserve tariff scope", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required for this database test");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("CREATE TEMP TABLE service_catalog (base_price numeric, service_type text)");
    await db.query("CREATE TEMP TABLE tariffs (service_catalog_id uuid)");
    await db.query("INSERT INTO service_catalog VALUES (10, 'reboque'), (NULL, 'residencial'), (NULL, 'outro')");
    await db.query("INSERT INTO tariffs VALUES (NULL), ('11111111-1111-4111-8111-111111111111')");
    await db.query(readFileSync(new URL("../prisma/migrations/20261229150000_service_pricing_mode/migration.sql", import.meta.url), "utf8"));
    await db.query(readFileSync(new URL("../prisma/migrations/20261229151000_tariff_scope_explicit/migration.sql", import.meta.url), "utf8"));
    const services = await db.query("SELECT pricing_mode, is_vehicle_service FROM service_catalog ORDER BY service_type");
    assert.deepEqual(services.rows, [
      { pricing_mode: "on_estimate", is_vehicle_service: null },
      { pricing_mode: "fixed", is_vehicle_service: true },
      { pricing_mode: "on_estimate", is_vehicle_service: false },
    ]);
    const tariffs = await db.query("SELECT applies_to_all_services FROM tariffs ORDER BY service_catalog_id NULLS FIRST");
    assert.deepEqual(tariffs.rows, [{ applies_to_all_services: true }, { applies_to_all_services: false }]);
  } finally {
    await db.end();
  }
});

test("F16: falha em qualquer ponto da migração da área de topo desfaz tudo, e a inteira aplica", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required for this database test");
  const migration = readFileSync(new URL("../prisma/migrations/20261229121000_yard_area_top_unique/migration.sql", import.meta.url), "utf8");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const schema = `f16_drill_${randomUUID().replaceAll("-", "")}`;
  const objects = async () => {
    const found = await db.query(
      `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'enforce_top_name_unique') AS columns,
              (SELECT count(*)::int FROM information_schema.routines WHERE routine_schema = $1) AS functions,
              (SELECT count(*)::int FROM information_schema.triggers WHERE trigger_schema = $1) AS triggers,
              (SELECT count(*)::int FROM pg_indexes WHERE schemaname = $1 AND indexname = 'yard_areas_parent_name_unique') AS indexes`,
      [schema],
    );
    return found.rows[0];
  };
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    await db.query("CREATE TABLE yard_areas (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, yard_id uuid NOT NULL, parent_id uuid, name text NOT NULL)");
    const before = await objects();
    assert.deepEqual(before, { columns: 0, functions: 0, triggers: 0, indexes: 0 });
    for (const next of ["UPDATE yard_areas AS area", "CREATE FUNCTION", "CREATE TRIGGER", "CREATE UNIQUE INDEX", "COMMIT;"]) {
      assert.equal(migration.split(next).length, 2, `${next} aparece uma vez na migração`);
      await assert.rejects(db.query(migration.replace(next, () => `SELECT 1 / 0;\n${next}`)), (error: { code?: string }) => error.code === "22012", next);
      await db.query("ROLLBACK");
      assert.deepEqual(await objects(), before, `falha antes de ${next} não deixa nada`);
    }
    await db.query(migration);
    assert.deepEqual(await objects(), { columns: 1, functions: 1, triggers: 1, indexes: 1 });
  } finally {
    await db.query("ROLLBACK");
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  }
});

test("migrações F24a trocam índices e o retorno restaura as definições anteriores", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para o drill");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("rollback do drill temporário");
  try {
    await assert.rejects(db.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL search_path TO pg_temp");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE vehicle_types (tenant_id uuid, name text, is_active boolean)");
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "vehicle_types_tenant_id_name_key" ON vehicle_types (tenant_id, name)');
      await tx.$executeRawUnsafe("CREATE TEMP TABLE official_authority_seals (tenant_id uuid, branch_id uuid, authority_unit_id uuid, status text)");
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "official_authority_seals_tenant_branch_authority_key" ON official_authority_seals (tenant_id, branch_id, authority_unit_id)');
      await tx.$executeRawUnsafe("CREATE TEMP TABLE holiday_dates (tenant_id uuid, scope text, month integer, day integer, is_active boolean)");
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_tenant_month_day_key" ON holiday_dates (tenant_id, month, day) WHERE tenant_id IS NOT NULL');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_global_month_day_key" ON holiday_dates (month, day) WHERE tenant_id IS NULL');
      for (const folder of ["20261229240000_vehicle_type_active_unique", "20261229241000_seal_role", "20261229242000_holiday_active_unique"]) {
        const sql = readFileSync(new URL(`../prisma/migrations/${folder}/migration.sql`, import.meta.url), "utf8");
        for (const statement of sql.split(";").map(x => x.trim()).filter(x => x && x !== "BEGIN" && x !== "COMMIT")) await tx.$executeRawUnsafe(statement);
      }
      async function definition(name: string) {
        const rows = await tx.$queryRaw<Array<{ definition: string | null }>>`SELECT pg_get_indexdef(to_regclass(${'pg_temp.' + name})) AS definition`;
        return rows[0]?.definition?.replace(/pg_temp_\d+/g, "pg_temp");
      }
      assert.equal(await definition("vehicle_types_tenant_name_active_unique"), "CREATE UNIQUE INDEX vehicle_types_tenant_name_active_unique ON pg_temp.vehicle_types USING btree (tenant_id, name) WHERE is_active");
      assert.equal(await definition("official_authority_seals_active_role_key"), "CREATE UNIQUE INDEX official_authority_seals_active_role_key ON pg_temp.official_authority_seals USING btree (tenant_id, branch_id, authority_unit_id, role_title) WHERE (status = 'ACTIVE'::text)");
      assert.equal(await definition("holiday_dates_tenant_scope_month_day_active_key"), "CREATE UNIQUE INDEX holiday_dates_tenant_scope_month_day_active_key ON pg_temp.holiday_dates USING btree (tenant_id, scope, month, day) WHERE (is_active AND (tenant_id IS NOT NULL))");
      assert.equal(await definition("holiday_dates_global_scope_month_day_active_key"), "CREATE UNIQUE INDEX holiday_dates_global_scope_month_day_active_key ON pg_temp.holiday_dates USING btree (scope, month, day) WHERE (is_active AND (tenant_id IS NULL))");
      await tx.$executeRawUnsafe('DROP INDEX "vehicle_types_tenant_name_active_unique"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "vehicle_types_tenant_id_name_key" ON vehicle_types (tenant_id, name)');
      await tx.$executeRawUnsafe('DROP INDEX "official_authority_seals_active_role_key"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "official_authority_seals_tenant_branch_authority_key" ON official_authority_seals (tenant_id, branch_id, authority_unit_id)');
      await tx.$executeRawUnsafe('DROP INDEX "holiday_dates_tenant_scope_month_day_active_key"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_tenant_month_day_key" ON holiday_dates (tenant_id, month, day) WHERE tenant_id IS NOT NULL');
      await tx.$executeRawUnsafe('DROP INDEX "holiday_dates_global_scope_month_day_active_key"');
      await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "holiday_dates_global_month_day_key" ON holiday_dates (month, day) WHERE tenant_id IS NULL');
      assert.equal(await definition("holiday_dates_global_month_day_key"), "CREATE UNIQUE INDEX holiday_dates_global_month_day_key ON pg_temp.holiday_dates USING btree (month, day) WHERE (tenant_id IS NULL)");
      assert.equal(await definition("vehicle_types_tenant_id_name_key"), "CREATE UNIQUE INDEX vehicle_types_tenant_id_name_key ON pg_temp.vehicle_types USING btree (tenant_id, name)");
      assert.equal(await definition("official_authority_seals_tenant_branch_authority_key"), "CREATE UNIQUE INDEX official_authority_seals_tenant_branch_authority_key ON pg_temp.official_authority_seals USING btree (tenant_id, branch_id, authority_unit_id)");
      assert.equal(await definition("holiday_dates_tenant_month_day_key"), "CREATE UNIQUE INDEX holiday_dates_tenant_month_day_key ON pg_temp.holiday_dates USING btree (tenant_id, month, day) WHERE (tenant_id IS NOT NULL)");
      throw rollback;
    }), error => error === rollback);
  } finally { await db.$disconnect(); }
});

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório para o drill");
const commissionMigration = readFileSync(new URL("../prisma/migrations/20261230150300_commission_scope/migration.sql", import.meta.url), "utf8");
const conditionalIndexes = readFileSync(new URL("../prisma/conditional-indexes/20261230150300_commission_scope.sql", import.meta.url), "utf8");

test("migração F18 aplica e desfaz colunas e FK em tabelas temporárias", async () => {
  const db = createPrismaClient(url);
  try {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("CREATE TEMP TABLE yards (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id,id)) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE commission_policies (tenant_id uuid NOT NULL, name text NOT NULL, status text NOT NULL) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE payout_recipients (tenant_id uuid NOT NULL, yard_id uuid NOT NULL, display_name text NOT NULL, status text NOT NULL) ON COMMIT DROP");
      const statements = commissionMigration.split(";").map((statement) => statement.trim()).filter(Boolean);
      assert.equal(statements.shift(), "BEGIN");
      assert.equal(statements.pop(), "COMMIT");
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      for (const statement of conditionalIndexes.replace(/^--.*$/gm, "").split(";").map((item) => item.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      const indexes = await tx.$queryRawUnsafe<Array<{ name: string; definition: string }>>("SELECT c.relname AS name, pg_get_indexdef(c.oid) AS definition FROM pg_class c WHERE c.relnamespace=pg_my_temp_schema() AND c.relname IN ('commission_policies_tenant_name_active_unique','payout_recipients_yard_name_active_unique') ORDER BY c.relname");
      assert.deepEqual(indexes.map((row) => [row.name, row.definition.replace(/ ON (?:pg_temp_\d+\.)?(commission_policies|payout_recipients) /, " ON pg_temp.$1 ").replace(/\s+/g, " ").trim()]), [
        ["commission_policies_tenant_name_active_unique", "CREATE UNIQUE INDEX commission_policies_tenant_name_active_unique ON pg_temp.commission_policies USING btree (tenant_id, name) WHERE (status <> 'archived'::text)"],
        ["payout_recipients_yard_name_active_unique", "CREATE UNIQUE INDEX payout_recipients_yard_name_active_unique ON pg_temp.payout_recipients USING btree (tenant_id, yard_id, display_name) WHERE (status <> 'INACTIVE'::text)"],
      ]);
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.commission_policies (tenant_id,name,status) VALUES ('00000000-0000-4000-8000-000000000001','X','active')");
      await tx.$executeRawUnsafe("SAVEPOINT duplicate_policy");
      await assert.rejects(tx.$executeRawUnsafe("INSERT INTO pg_temp.commission_policies (tenant_id,name,status) VALUES ('00000000-0000-4000-8000-000000000001','X','draft')"), /commission_policies_tenant_name_active_unique/);
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT duplicate_policy");
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.commission_policies (tenant_id,name,status) VALUES ('00000000-0000-4000-8000-000000000001','X','archived')");
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.payout_recipients (tenant_id,yard_id,display_name,status) VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','X','ACTIVE')");
      await tx.$executeRawUnsafe("SAVEPOINT duplicate_recipient");
      await assert.rejects(tx.$executeRawUnsafe("INSERT INTO pg_temp.payout_recipients (tenant_id,yard_id,display_name,status) VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','X','PENDING_ACCOUNT')"), /payout_recipients_yard_name_active_unique/);
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT duplicate_recipient");
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.payout_recipients (tenant_id,yard_id,display_name,status) VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','X','INACTIVE')");
      const constraints = await tx.$queryRawUnsafe<Array<{ name: string; definition: string }>>("SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='pg_temp.commission_policies'::regclass AND conname='commission_policies_yard_fkey'");
      assert.deepEqual(constraints.map((item) => [item.name, item.definition.replace(/REFERENCES pg_temp_\d+\./, "REFERENCES ").replace(/\s+/g, " ").trim()]), [["commission_policies_yard_fkey", "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"]]);
      const columns = await tx.$queryRawUnsafe<Array<{ table_name: string; column_name: string }>>("SELECT c.relname AS table_name, a.attname AS column_name FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE ((c.oid='pg_temp.commission_policies'::regclass AND a.attname='yard_id') OR (c.oid='pg_temp.payout_recipients'::regclass AND a.attname='effective_from')) AND NOT a.attisdropped ORDER BY c.relname");
      assert.deepEqual(columns, [{ table_name: "commission_policies", column_name: "yard_id" }, { table_name: "payout_recipients", column_name: "effective_from" }]);
      await tx.$executeRawUnsafe("DROP INDEX pg_temp.commission_policies_tenant_name_active_unique");
      await tx.$executeRawUnsafe("DROP INDEX pg_temp.payout_recipients_yard_name_active_unique");
      const remainingIndexes = await tx.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*) AS count FROM pg_class WHERE relnamespace=pg_my_temp_schema() AND relname IN ('commission_policies_tenant_name_active_unique','payout_recipients_yard_name_active_unique')");
      assert.equal(remainingIndexes[0]?.count, 0n);
      await tx.$executeRawUnsafe("ALTER TABLE pg_temp.commission_policies DROP CONSTRAINT commission_policies_yard_fkey, DROP COLUMN yard_id");
      await tx.$executeRawUnsafe("ALTER TABLE pg_temp.payout_recipients DROP COLUMN effective_from");
      const remaining = await tx.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*) AS count FROM pg_attribute WHERE ((attrelid='pg_temp.commission_policies'::regclass AND attname='yard_id') OR (attrelid='pg_temp.payout_recipients'::regclass AND attname='effective_from')) AND NOT attisdropped");
      assert.equal(remaining[0]?.count, 0n);
    });
  } finally {
    await db.$disconnect();
  }
});

test("F19 migração fiscal preserva registros antigos e protege os três índices desde DRAFT", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para este teste");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`
      CREATE TEMP TABLE fiscal_service_classifications (
        id int, tenant_id int, branch_id int, service_code text, status text, created_at date DEFAULT CURRENT_DATE
      );
      CREATE TEMP TABLE fiscal_tax_rules (
        id int, tenant_id int, tax_code text, scope_type text, economic_group_id int, yard_id int,
        status text, created_at date DEFAULT CURRENT_DATE
      );
      INSERT INTO fiscal_service_classifications (id, tenant_id, branch_id, service_code, status) VALUES
        (1, 1, NULL, 'A', 'DRAFT'), (2, 1, 10, 'A', 'ACTIVE'), (3, 1, NULL, 'A', 'RETIRED');
      INSERT INTO fiscal_tax_rules (id, tenant_id, tax_code, scope_type, economic_group_id, yard_id, status) VALUES
        (1, 1, 'ISS', 'YARD', NULL, 10, 'DRAFT'), (2, 1, 'ISS', 'YARD', NULL, 10, 'ACTIVE'),
        (3, 1, 'ISS', 'GROUP', 10, NULL, 'DRAFT'), (4, 1, 'ISS', 'GROUP', 10, NULL, 'ACTIVE');
    `);
    const sql = readFileSync(new URL("../prisma/migrations/20270101120000_fiscal_uniques/migration.sql", import.meta.url), "utf8");
    assert.equal(sql.split("COMMIT;").length, 2);
    await assert.rejects(client.query(sql.replace("COMMIT;", "SELECT 1 / 0; COMMIT;")), { code: "22012" });
    await client.query("ROLLBACK");
    await assert.rejects(client.query("SELECT all_branches FROM fiscal_service_classifications"), { code: "42703" });
    await assert.rejects(client.query("SELECT legacy_duplicate FROM fiscal_tax_rules"), { code: "42703" });
    await client.query(sql);

    const classifications = await client.query("SELECT id, status, all_branches, legacy_duplicate FROM fiscal_service_classifications ORDER BY id");
    assert.deepEqual(classifications.rows, [
      { id: 1, status: "DRAFT", all_branches: true, legacy_duplicate: false },
      { id: 2, status: "ACTIVE", all_branches: false, legacy_duplicate: true },
      { id: 3, status: "RETIRED", all_branches: true, legacy_duplicate: false },
    ]);
    const rules = await client.query("SELECT id, status, legacy_duplicate FROM fiscal_tax_rules ORDER BY id");
    assert.deepEqual(rules.rows, [
      { id: 1, status: "DRAFT", legacy_duplicate: false },
      { id: 2, status: "ACTIVE", legacy_duplicate: true },
      { id: 3, status: "DRAFT", legacy_duplicate: false },
      { id: 4, status: "ACTIVE", legacy_duplicate: true },
    ]);

    const { rows: indexes } = await client.query<{ indexname: string; indexdef: string }>(`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = (SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema())
      ORDER BY indexname
    `);
    assert.deepEqual(indexes.map(({ indexname, indexdef }) => [
      indexname, indexdef.replace(/\bpg_temp(?:_\d+)?\./u, "").replace(/\s+/gu, " "),
    ]), [
      ["fiscal_classification_code_open_uidx", "CREATE UNIQUE INDEX fiscal_classification_code_open_uidx ON fiscal_service_classifications USING btree (tenant_id, service_code) WHERE ((status <> 'RETIRED'::text) AND (NOT legacy_duplicate))"],
      ["fiscal_tax_rule_group_code_open_uidx", "CREATE UNIQUE INDEX fiscal_tax_rule_group_code_open_uidx ON fiscal_tax_rules USING btree (tenant_id, tax_code, economic_group_id) WHERE ((status <> 'RETIRED'::text) AND (NOT legacy_duplicate) AND (scope_type = 'GROUP'::text))"],
      ["fiscal_tax_rule_yard_code_open_uidx", "CREATE UNIQUE INDEX fiscal_tax_rule_yard_code_open_uidx ON fiscal_tax_rules USING btree (tenant_id, tax_code, yard_id) WHERE ((status <> 'RETIRED'::text) AND (NOT legacy_duplicate) AND (scope_type = 'YARD'::text))"],
    ]);
    await assert.rejects(
      client.query("INSERT INTO fiscal_service_classifications (id, tenant_id, service_code, status) VALUES (4, 1, 'A', 'DRAFT')"),
      { code: "23505", constraint: "fiscal_classification_code_open_uidx" },
    );
    const insertRule = (scope: string, group: number | null, yard: number | null, status: string) => client.query(
      "INSERT INTO fiscal_tax_rules (id, tenant_id, tax_code, scope_type, economic_group_id, yard_id, status) VALUES (5, 1, 'ISS', $1, $2, $3, $4)",
      [scope, group, yard, status],
    );
    await assert.rejects(insertRule("GROUP", 10, null, "DRAFT"), { code: "23505", constraint: "fiscal_tax_rule_group_code_open_uidx" });
    await assert.rejects(insertRule("YARD", null, 10, "DRAFT"), { code: "23505", constraint: "fiscal_tax_rule_yard_code_open_uidx" });
    assert.equal((await insertRule("YARD", null, 10, "RETIRED")).rowCount, 1);
    assert.equal((await insertRule("YARD", null, 11, "DRAFT")).rowCount, 1);
  } finally {
    await client.end();
  }
});

// B-CADSEM F20 — ensaio por prefixo da migração 20270101110000_jurisdiction_yards (a que pátios o convênio se
// aplica), numa base descartável só deste arquivo: desce, falha em cada prefixo sem deixar nada, sobe igual,
// mantém o convênio antigo valendo para todos os pátios e recusa o pátio de outra organização.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20270101110000_jurisdiction_yards";

const sql = () => readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const statementsOf = (): string[] =>
  sql()
    .split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));

const DOWN = ["DROP TABLE jurisdiction_profile_yards", "ALTER TABLE jurisdiction_profiles DROP COLUMN applies_to_all_yards"];

test("a migração da aplicação por pátio é transacional e só acrescenta", () => {
  const executable = sql().split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE|DELETE\s+FROM)\b/i.test(executable.join("\n")), false);
  assert.equal(statementsOf().length, 5, "o ensaio passa por cada sentença do arquivo real");
});

if (!connectionString) {
  test("ensaio da aplicação por pátio exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no job com PostgreSQL." });
} else describe("ensaio da migração de convênios", () => {
  type Db = ReturnType<typeof createPrismaClient>;
  const admin: Db = createPrismaClient(connectionString);
  const base = decodeURIComponent(new URL(connectionString).pathname.slice(1)) || "postgres";
  const database = `${base.slice(0, 50)}_jyd_${randomUUID().slice(0, 8)}`;
  const target = new URL(connectionString);
  target.pathname = `/${database}`;
  let db: Db;
  let databaseCreated = false;

  before(async () => {
    assert.match(database, /^[a-z0-9_-]+$/i);
    assert.notEqual(database, base);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE template0`);
    databaseCreated = true;
    const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
  });
  after(async () => {
    await db?.$disconnect();
    try {
      if (databaseCreated) await admin.$executeRawUnsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
    } finally {
      await admin.$disconnect();
    }
  });

  const run = (list: readonly string[]) =>
    db.$transaction(async (tx) => { for (const statement of list) await tx.$executeRawUnsafe(statement); }, { timeout: 60_000 });

  /** Tudo que a migração cria: colunas, restrições, índices, política e as duas travas de linha. */
  const objects = async (): Promise<string[]> => {
    const rows = await db.$queryRawUnsafe<Array<{ x: string }>>(`
      SELECT 'coluna ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull AS x
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind = 'r'
         AND (c.relname = 'jurisdiction_profile_yards' OR (c.relname = 'jurisdiction_profiles' AND a.attname = 'applies_to_all_yards'))
      UNION ALL
      SELECT 'restricao ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE contype <> 'n' AND conname LIKE 'jurisdiction_profile_yards%'
      UNION ALL
      SELECT 'indice ' || indexdef FROM pg_indexes WHERE tablename = 'jurisdiction_profile_yards'
      UNION ALL
      SELECT 'politica ' || policyname || ' ' || qual || ' ' || with_check FROM pg_policies WHERE tablename = 'jurisdiction_profile_yards'
      UNION ALL
      SELECT 'rls ' || relrowsecurity || ' ' || relforcerowsecurity FROM pg_class WHERE relkind = 'r' AND relname = 'jurisdiction_profile_yards'
      ORDER BY 1`);
    return rows.map((row) => row.x);
  };

  const insertOne = async (query: string, ...values: string[]): Promise<string> =>
    (await db.$queryRawUnsafe<Array<{ id: string }>>(`${query} RETURNING id::text`, ...values))[0]!.id;
  const tenantNamed = (slug: string) => insertOne("INSERT INTO tenants (name, slug) VALUES ($1, $1)", slug);
  const yardOf = async (tenantId: string) => {
    const branchId = await insertOne("INSERT INTO branches (tenant_id, name, code, kind) VALUES ($1::uuid, 'Filial do convênio', 'CONVENIO', 'FILIAL')", tenantId);
    return insertOne("INSERT INTO yards (tenant_id, name, address, branch_id) VALUES ($1::uuid, 'Pátio', 'Endereço', $2::uuid)", tenantId, branchId);
  };

  test(`${MIGRATION}: desce, falha em cada prefixo sem deixar nada, sobe igual e mantém o convênio antigo`, async () => {
    const complete = await objects();
    assert.ok(complete.includes("rls true true"), "isolamento por organização ligado e forçado");
    assert.ok(complete.some((x) => x.startsWith("politica jurisdiction_profile_yards_tenant_isolation") && x.split("app.current_tenant_id").length === 3), "a política vale para ler e para gravar");

    await run(DOWN);
    assert.deepEqual(await objects(), [], "a volta desfaz tudo");

    const tenantId = await tenantNamed(`jyd-a-${randomUUID()}`);
    const profileId = await insertOne("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Convênio antigo', 'PUBLIC_AGREEMENT')", tenantId);

    const statements = statementsOf();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(run([...statements.slice(0, prefix), "SELECT 1/0"]), /division by zero/);
      assert.deepEqual(await objects(), [], `prefixo ${prefix}`);
    }

    await run(statements);
    assert.deepEqual(await objects(), complete, "sobe com a mesma forma");
    const [old] = await db.$queryRawUnsafe<Array<{ all: boolean }>>('SELECT applies_to_all_yards AS "all" FROM jurisdiction_profiles WHERE id = $1::uuid', profileId);
    assert.equal(old!.all, true, "o convênio antigo continua valendo para todos os pátios");

    const link = "INSERT INTO jurisdiction_profile_yards (tenant_id, profile_id, yard_id) VALUES ($1::uuid, $2::uuid, $3::uuid)";
    await db.$executeRawUnsafe(link, tenantId, profileId, await yardOf(tenantId));
    const otherTenantId = await tenantNamed(`jyd-b-${randomUUID()}`);
    await assert.rejects(db.$executeRawUnsafe(link, tenantId, profileId, await yardOf(otherTenantId)), /jurisdiction_profile_yards_tenant_id_yard_id_fkey/);
  });
});
