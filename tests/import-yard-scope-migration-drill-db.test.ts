import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

const migration = "20270107233000_import_batch_yard_scope";

function migrationFile(name: string): URL {
  return new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url);
}

test("T-41: o recorte do lote preserva linhas e inserts legados na ida, volta e reaplicação", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para o drill");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  const schema = `import_yard_scope_${randomUUID().replaceAll("-", "")}`;
  const tenant = randomUUID();
  const legacyInsert = `
    INSERT INTO legacy_import_batches
      (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope,
       source_organization_map_version)
    VALUES ($1, 'snapshot', 'extractor', 'transformer', 'dictionary', 'yard', 'map-v1')
  `;
  const columns = async () => (await db.query(`
    SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = 'legacy_import_batches'
       AND column_name IN ('target_yard_legacy_id', 'dry_run')
     ORDER BY column_name
  `, [schema])).rows;
  const policies = async () => (await db.query(`
    SELECT c.relrowsecurity, c.relforcerowsecurity, p.policyname, p.permissive, p.roles::text, p.cmd, p.qual, p.with_check
      FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname
     WHERE c.oid = 'legacy_import_batches'::regclass AND p.schemaname = $1
     ORDER BY p.policyname
  `, [schema])).rows;
  const indexes = async () => (await db.query(`
    SELECT indexname, replace(indexdef, $1 || '.', '') AS indexdef
      FROM pg_indexes
     WHERE schemaname = $1 AND tablename = 'legacy_import_batches'
     ORDER BY indexname
  `, [schema])).rows;
  const readLegacy = async (id: string) => (await db.query(
    "SELECT to_jsonb(b) - 'target_yard_legacy_id' - 'dry_run' AS row FROM legacy_import_batches b WHERE id = $1",
    [id],
  )).rows[0]?.row;
  const readScope = async (id: string) => (await db.query(
    "SELECT target_yard_legacy_id, dry_run FROM legacy_import_batches WHERE id = $1", [id],
  )).rows[0];
  const unscoped = { target_yard_legacy_id: null, dry_run: false };

  await db.connect();
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    // Somente as dependências externas do DDL de origem; a tabela do lote vem da migração real.
    await db.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE historical_records (tenant_id uuid, import_batch_id uuid);
      CREATE TABLE historical_attachments (tenant_id uuid, import_batch_id uuid);
      CREATE TABLE historical_links (tenant_id uuid, import_batch_id uuid);
      CREATE TABLE permissions (id uuid DEFAULT gen_random_uuid(), key text UNIQUE, description text);
      CREATE TABLE roles (id uuid, key text);
      CREATE TABLE role_permissions (role_id uuid, permission_id uuid, UNIQUE (role_id, permission_id));
    `);
    for (const name of [
      "20261201170000_add_legacy_import_map",
      "20261201210000_add_legacy_import_batch_source_organization_map_version",
    ]) {
      await db.query(readFileSync(migrationFile(name), "utf8"));
    }

    await db.query("INSERT INTO tenants (id) VALUES ($1)", [tenant]);
    await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    const legacyId = (await db.query(`${legacyInsert} RETURNING id`, [tenant])).rows[0].id;
    const legacy = await readLegacy(legacyId);
    assert.equal(legacy.source_organization_map_version, "map-v1");
    assert.deepEqual(await columns(), []);
    const originalPolicies = await policies();
    assert.deepEqual(originalPolicies.map(({ policyname, relrowsecurity, relforcerowsecurity }) =>
      [policyname, relrowsecurity, relforcerowsecurity]), [["legacy_import_batches_tenant_isolation", true, true]]);
    const originalIndexes = await indexes();
    assert.deepEqual(originalIndexes.find(({ indexname }) => indexname === "legacy_import_batches_tenant_id_id_key"), {
      indexname: "legacy_import_batches_tenant_id_id_key",
      indexdef: "CREATE UNIQUE INDEX legacy_import_batches_tenant_id_id_key ON legacy_import_batches USING btree (tenant_id, id)",
    });

    const sql = readFileSync(migrationFile(migration), "utf8");
    assert.match(sql, /^BEGIN;$/m);
    await db.query(sql);
    assert.deepEqual(await columns(), [
      { column_name: "dry_run", data_type: "boolean", is_nullable: "NO", column_default: "false" },
      { column_name: "target_yard_legacy_id", data_type: "text", is_nullable: "YES", column_default: null },
    ]);
    assert.deepEqual(await readLegacy(legacyId), legacy);
    assert.deepEqual(await readScope(legacyId), unscoped);

    const beforeCommit = sql.replace(/^COMMIT;/m, "SELECT 1 / 0;\nCOMMIT;");
    assert.notEqual(beforeCommit, sql);
    // A reversão manual só é usada antes de gravar valores novos de recorte ou simulação.
    const rollback = sql.split("\n").filter((line) => line.startsWith("-- rollback: "))
      .map((line) => line.slice("-- rollback: ".length)).join("\n");
    assert.ok(rollback);
    await db.query(rollback);
    assert.deepEqual(await columns(), []);
    assert.deepEqual(await readLegacy(legacyId), legacy);
    const secondLegacyId = (await db.query(`${legacyInsert} RETURNING id`, [tenant])).rows[0].id;
    const secondLegacy = await readLegacy(secondLegacyId);

    await assert.rejects(db.query(beforeCommit), { code: "22012" });
    await db.query("ROLLBACK");
    assert.deepEqual(await columns(), []);
    assert.deepEqual(await readLegacy(secondLegacyId), secondLegacy);

    await db.query(sql);
    assert.deepEqual(await readLegacy(legacyId), legacy);
    assert.deepEqual(await readLegacy(secondLegacyId), secondLegacy);
    assert.deepEqual(await readScope(legacyId), unscoped);
    assert.deepEqual(await readScope(secondLegacyId), unscoped);

    const oldWriter = await db.query(`${legacyInsert} RETURNING target_yard_legacy_id, dry_run`, [tenant]);
    assert.deepEqual(oldWriter.rows, [unscoped]);
    const insertScoped = async (yard: string, dryRun: boolean) => (await db.query(`
      INSERT INTO legacy_import_batches
        (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope,
         source_organization_map_version, target_yard_legacy_id, dry_run)
      VALUES ($1, 'snapshot', 'extractor', 'transformer', 'dictionary', 'yard', 'map-v1', $2, $3)
      RETURNING id
    `, [tenant, yard, dryRun])).rows[0].id;
    const simulationId = await insertScoped("007", true);
    const executionId = await insertScoped("8", false);
    assert.deepEqual(await readScope(simulationId), { target_yard_legacy_id: "007", dry_run: true });
    assert.deepEqual(await readScope(executionId), { target_yard_legacy_id: "8", dry_run: false });
    assert.deepEqual(await policies(), originalPolicies);
    assert.deepEqual(await indexes(), originalIndexes);
  } finally {
    try {
      await db.query("ROLLBACK");
      await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await db.end();
    }
  }
});
