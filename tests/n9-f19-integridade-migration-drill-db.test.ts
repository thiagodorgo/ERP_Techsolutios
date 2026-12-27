import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório");
const readMigration = (folder: string) =>
  readFileSync(new URL(`../prisma/migrations/${folder}/migration.sql`, import.meta.url), "utf8");
const previous = readMigration("20270101120000_fiscal_uniques");
const migration = readMigration("20270105140500_f19_fiscal_open_occupancy");
const tenant = "11111111-1111-4111-8111-111111111111";
const scope = "22222222-2222-4222-8222-222222222222";
const noScope = "00000000-0000-0000-0000-000000000000";

test("T-3 drill reverte backfill e objetos em falha antes do COMMIT", async () => {
  await withLegacy(async (db, sql, schema) => {
    const before = await snapshot(db);
    assert.equal(sql.split("COMMIT;").length, 2);
    await assert.rejects(db.query(sql.replace("COMMIT;", "SELECT 1 / 0; COMMIT;")), { code: "22012" });
    await db.query("ROLLBACK");
    assert.deepEqual(await snapshot(db), before);
    assert.deepEqual(await catalog(db, schema), { checks: [], indexes: before.indexes, triggers: [], routines: [] });
    assert.deepEqual((await db.query("SELECT to_regclass('fiscal_open_occupancy') AS counter")).rows, [{ counter: null }]);
  });
});

test("T-3 backfill conta todo legado e preserva IDs, estados, vínculos e índices", async () => {
  await withLegacy(async (db, sql, schema) => {
    const before = await snapshot(db);
    await db.query(sql);
    assert.deepEqual(await snapshot(db), before);
    assert.deepEqual((await db.query(
      "SELECT fiscal_code, scope_kind, scope_id, open_count::int FROM fiscal_open_occupancy ORDER BY fiscal_code, scope_kind",
    )).rows, [
      { fiscal_code: "ISS", scope_kind: "GROUP", scope_id: scope, open_count: 2 },
      { fiscal_code: "ISS", scope_kind: "YARD", scope_id: scope, open_count: 2 },
      { fiscal_code: "SERV", scope_kind: "CLASSIFICATION", scope_id: noScope, open_count: 2 },
    ]);

    const retire = (table: string, id: number) => db.query(`UPDATE ${table} SET status = 'RETIRED' WHERE id = $1`, [id]);
    const check = async (
      table: string, representative: number, remaining: number, insert: () => Promise<{ rowCount: number | null }>,
    ) => {
      await retire(table, representative);
      await assert.rejects(insert(), { code: "23505", constraint: "fiscal_open_occupancy_pkey" });
      await retire(table, remaining);
      assert.equal((await insert()).rowCount, 1);
    };
    await check("fiscal_service_classifications", 1, 2, () => db.query(
      "INSERT INTO fiscal_service_classifications (id, tenant_id, service_code, status) VALUES (5, $1, 'SERV', 'DRAFT')", [tenant],
    ));
    await check("fiscal_tax_rules", 1, 2, () => db.query(
      "INSERT INTO fiscal_tax_rules (id, tenant_id, tax_code, scope_type, economic_group_id, status) VALUES (5, $1, 'ISS', 'GROUP', $2, 'DRAFT')", [tenant, scope],
    ));
    await check("fiscal_tax_rules", 3, 4, () => db.query(
      "INSERT INTO fiscal_tax_rules (id, tenant_id, tax_code, scope_type, yard_id, status) VALUES (6, $1, 'ISS', 'YARD', $2, 'DRAFT')", [tenant, scope],
    ));

    // Uma mudança no estado que conserva a chave não altera o saldo.
    await db.query("UPDATE fiscal_tax_rules SET status = 'ACTIVE' WHERE id = 5");
    assert.deepEqual((await db.query("SELECT open_count::int FROM fiscal_open_occupancy")).rows, [
      { open_count: 1 }, { open_count: 1 }, { open_count: 1 },
    ]);

    // Reativação e mudança de discriminador também reservam o destino.
    await assert.rejects(db.query("UPDATE fiscal_tax_rules SET status = 'ACTIVE' WHERE id = 2"), {
      code: "23505", constraint: "fiscal_open_occupancy_pkey",
    });
    await db.query("DELETE FROM fiscal_tax_rules WHERE id = 5");
    assert.equal((await db.query("UPDATE fiscal_tax_rules SET status = 'ACTIVE' WHERE id = 2")).rowCount, 1);
    await assert.rejects(db.query(
      "UPDATE fiscal_tax_rules SET scope_type = 'YARD', yard_id = $1, economic_group_id = NULL WHERE id = 2", [scope],
    ), { code: "23505", constraint: "fiscal_open_occupancy_pkey" });
    assert.deepEqual((await db.query("SELECT status, scope_type FROM fiscal_tax_rules WHERE id = 2")).rows, [
      { status: "ACTIVE", scope_type: "GROUP" },
    ]);
    assert.deepEqual((await db.query(
      "SELECT scope_kind, open_count::int FROM fiscal_open_occupancy WHERE fiscal_code = 'ISS' ORDER BY scope_kind",
    )).rows, [{ scope_kind: "GROUP", open_count: 1 }, { scope_kind: "YARD", open_count: 1 }]);

    assert.deepEqual(await catalog(db, schema), {
      checks: [
        { name: "fiscal_open_occupancy_count_chk", definition: "CHECK ((open_count >= 0))" },
        { name: "fiscal_open_occupancy_scope_chk", definition: "CHECK ((((scope_kind = 'CLASSIFICATION'::text) AND (scope_id = '00000000-0000-0000-0000-000000000000'::uuid)) OR (scope_kind = ANY (ARRAY['GROUP'::text, 'YARD'::text]))))" },
      ],
      indexes: [
        before.indexes[0],
        { name: "fiscal_open_occupancy_pkey", definition: "CREATE UNIQUE INDEX fiscal_open_occupancy_pkey ON fiscal_open_occupancy USING btree (tenant_id, fiscal_code, scope_kind, scope_id)" },
        ...before.indexes.slice(1),
      ],
      triggers: [
        { name: "fiscal_open_occupancy_guard_write", definition: "CREATE TRIGGER fiscal_open_occupancy_guard_write BEFORE INSERT OR DELETE OR UPDATE ON fiscal_open_occupancy FOR EACH ROW EXECUTE FUNCTION fiscal_open_occupancy_guard_write()" },
        { name: "fiscal_service_classifications_track_occupancy", definition: "CREATE TRIGGER fiscal_service_classifications_track_occupancy AFTER INSERT OR DELETE OR UPDATE ON fiscal_service_classifications FOR EACH ROW EXECUTE FUNCTION fiscal_open_occupancy_track_source()" },
        { name: "fiscal_tax_rules_track_occupancy", definition: "CREATE TRIGGER fiscal_tax_rules_track_occupancy AFTER INSERT OR DELETE OR UPDATE ON fiscal_tax_rules FOR EACH ROW EXECUTE FUNCTION fiscal_open_occupancy_track_source()" },
      ],
      routines: [
        { name: "fiscal_open_occupancy_guard_write", security_definer: false, config: ["search_path=pg_catalog, pg_temp"] },
        { name: "fiscal_open_occupancy_track_source", security_definer: false, config: ["search_path=pg_catalog, pg_temp"] },
      ],
    });
  });
});

async function withLegacy(run: (db: Client, sql: string, schema: string) => Promise<void>) {
  const schema = `f19_drill_${randomUUID().replaceAll("-", "")}`;
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema}; SET search_path = ${schema}, pg_catalog`);
    await db.query(`
      CREATE TABLE fiscal_service_classifications (
        id int NOT NULL UNIQUE, tenant_id uuid NOT NULL, branch_id uuid, service_code text NOT NULL,
        status text NOT NULL, created_at date DEFAULT CURRENT_DATE
      );
      CREATE TABLE fiscal_tax_rules (
        id int NOT NULL UNIQUE, tenant_id uuid NOT NULL, tax_code text NOT NULL, scope_type text NOT NULL,
        economic_group_id uuid, yard_id uuid, status text NOT NULL, created_at date DEFAULT CURRENT_DATE
      );
      CREATE TABLE fiscal_document_fixture (classification_id int REFERENCES fiscal_service_classifications(id));
      CREATE TABLE tax_version_fixture (supersedes_rule_id int REFERENCES fiscal_tax_rules(id));
    `);
    await db.query(`
      INSERT INTO fiscal_service_classifications (id, tenant_id, service_code, status) VALUES
        (1, $1, 'SERV', 'DRAFT'), (2, $1, 'SERV', 'ACTIVE'), (3, $1, 'SERV', 'RETIRED')
    `, [tenant]);
    await db.query(`
      INSERT INTO fiscal_tax_rules (id, tenant_id, tax_code, scope_type, economic_group_id, yard_id, status) VALUES
        (1, $1, 'ISS', 'GROUP', $2, NULL, 'DRAFT'), (2, $1, 'ISS', 'GROUP', $2, NULL, 'ACTIVE'),
        (3, $1, 'ISS', 'YARD', NULL, $2, 'DRAFT'), (4, $1, 'ISS', 'YARD', NULL, $2, 'ACTIVE')
    `, [tenant, scope]);
    await db.query("INSERT INTO fiscal_document_fixture VALUES (2); INSERT INTO tax_version_fixture VALUES (2), (4)");
    await db.query(previous);
    await run(db, migration.replaceAll("public.", `${schema}.`), schema);
  } finally {
    try {
      await db.query("ROLLBACK");
      await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await db.end();
    }
  }
}

async function snapshot(db: Client) {
  const { rows: [{ schema }] } = await db.query("SELECT current_schema() AS schema");
  const indexes = (await catalog(db, schema)).indexes.filter(({ name }) => name !== "fiscal_open_occupancy_pkey");
  assert.deepEqual(indexes, [
    { name: "fiscal_classification_code_open_uidx", definition: "CREATE UNIQUE INDEX fiscal_classification_code_open_uidx ON fiscal_service_classifications USING btree (tenant_id, service_code) WHERE ((status <> 'RETIRED'::text) AND (NOT legacy_duplicate))" },
    { name: "fiscal_tax_rule_group_code_open_uidx", definition: "CREATE UNIQUE INDEX fiscal_tax_rule_group_code_open_uidx ON fiscal_tax_rules USING btree (tenant_id, tax_code, economic_group_id) WHERE ((status <> 'RETIRED'::text) AND (NOT legacy_duplicate) AND (scope_type = 'GROUP'::text))" },
    { name: "fiscal_tax_rule_yard_code_open_uidx", definition: "CREATE UNIQUE INDEX fiscal_tax_rule_yard_code_open_uidx ON fiscal_tax_rules USING btree (tenant_id, tax_code, yard_id) WHERE ((status <> 'RETIRED'::text) AND (NOT legacy_duplicate) AND (scope_type = 'YARD'::text))" },
  ]);
  return {
    indexes,
    classifications: (await db.query("SELECT * FROM fiscal_service_classifications ORDER BY id")).rows,
    rules: (await db.query("SELECT * FROM fiscal_tax_rules ORDER BY id")).rows,
    documents: (await db.query("SELECT classification_id FROM fiscal_document_fixture ORDER BY 1")).rows,
    versions: (await db.query("SELECT supersedes_rule_id FROM tax_version_fixture ORDER BY 1")).rows,
  };
}

async function catalog(db: Client, schema: string) {
  const definitions = (rows: Array<{ name: string; definition: string }>) => rows.map(({ name, definition }) => ({
    name, definition: definition.replaceAll(`${schema}.`, "").replace(/\s+/g, " ").trim(),
  }));
  return {
    checks: definitions((await db.query(`
      SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = $1 AND c.conrelid = to_regclass('fiscal_open_occupancy') AND c.contype = 'c'
      ORDER BY c.conname
    `, [schema])).rows),
    indexes: definitions((await db.query(`
      SELECT indexname AS name, indexdef AS definition FROM pg_indexes
      WHERE schemaname = $1 AND (indexname = ANY($2::text[]) OR tablename = 'fiscal_open_occupancy')
      ORDER BY indexname
    `, [schema, ["fiscal_classification_code_open_uidx", "fiscal_tax_rule_group_code_open_uidx", "fiscal_tax_rule_yard_code_open_uidx"]])).rows),
    triggers: definitions((await db.query(`
      SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND NOT t.tgisinternal
      ORDER BY t.tgname
    `, [schema])).rows),
    routines: (await db.query(`
      SELECT p.proname AS name, p.prosecdef AS security_definer, p.proconfig AS config
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 ORDER BY p.proname
    `, [schema])).rows,
  };
}
