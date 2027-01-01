import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const MIGRATION = "20270108085901_add_fiscal_cte_transport_confirmations";
const TABLE = "fiscal_cte_transport_confirmations";
const MIGRATIONS = path.resolve("prisma/migrations");
const resolve = createRequire(import.meta.url).resolve;
const IMMUTABLE = `${TABLE}_immutable`;

function deploy(url: string, config?: string) {
  execFileSync(process.execPath, [
    resolve("prisma/build/index.js"), "migrate", "deploy", ...(config ? ["--config", config] : []),
  ], { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe", timeout: 900_000 });
}

function deployPrefix(url: string) {
  const root = mkdtempSync(path.join(tmpdir(), "cte-route-source-"));
  const migrations = path.join(root, "migrations");
  mkdirSync(migrations);
  for (const name of readdirSync(MIGRATIONS)) {
    if (name < MIGRATION || name === "migration_lock.toml") {
      cpSync(path.join(MIGRATIONS, name), path.join(migrations, name), { recursive: true });
    }
  }
  const config = path.join(root, "prisma.config.mjs");
  writeFileSync(config, [
    `import * as lib from ${JSON.stringify(pathToFileURL(resolve("prisma/config")).href)};`,
    "const defineConfig = lib.defineConfig ?? lib.default.defineConfig;",
    `export default defineConfig({ schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))},`,
    `migrations: { path: ${JSON.stringify(migrations)} }, datasource: { url: process.env.DATABASE_URL } });`,
  ].join("\n"));
  deploy(url, config);
}

async function catalog(db: Client) {
  const { rows: columns } = await db.query(`
    SELECT column_name, data_type, is_nullable, column_default, datetime_precision
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position
  `, [TABLE]);
  const { rows: constraints } = await db.query(`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = $1::regclass ORDER BY conname COLLATE "C"
  `, [`public.${TABLE}`]);
  const { rows: indexes } = await db.query(`
    SELECT indexname AS name, indexdef AS definition FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname COLLATE "C"
  `, [TABLE]);
  const { rows: policies } = await db.query(`
    SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced, p.policyname AS name,
      p.cmd, p.permissive, p.roles::text, p.qual, p.with_check
    FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname AND p.schemaname = 'public'
    WHERE c.oid = $1::regclass ORDER BY p.policyname
  `, [`public.${TABLE}`]);
  const { rows: triggers } = await db.query(`
    SELECT tgname AS name, tgenabled AS enabled, pg_get_triggerdef(oid) AS definition
    FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname
  `, [`public.${TABLE}`]);
  return { columns, constraints, indexes, policies, triggers };
}

function assertCatalog(actual: Awaited<ReturnType<typeof catalog>>) {
  const municipalityCheck = (end: string) =>
    `CHECK (((btrim(${end}_city) <> ''::text) AND (${end}_uf ~ '^[A-Z]{2}$'::text) AND (${end}_ibge ~ '^[0-9]{7}$'::text)))`;
  assert.deepEqual(actual.constraints, [
    { name: `${TABLE}_destination_check`, definition: municipalityCheck("destination") },
    { name: `${TABLE}_origin_check`, definition: municipalityCheck("origin") },
    { name: `${TABLE}_pkey`, definition: "PRIMARY KEY (id)" },
    {
      name: `${TABLE}_process_fkey`,
      definition: "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    },
    { name: `${TABLE}_version_check`, definition: "CHECK ((version > 0))" },
  ]);
  assert.deepEqual(actual.indexes, [
    { name: `${TABLE}_pkey`, definition: `CREATE UNIQUE INDEX ${TABLE}_pkey ON public.${TABLE} USING btree (id)` },
    {
      name: `${TABLE}_process_version_key`,
      definition: `CREATE UNIQUE INDEX ${TABLE}_process_version_key ON public.${TABLE} USING btree (tenant_id, process_id, version)`,
    },
  ]);
  const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(actual.policies, [{
    enabled: true, forced: true, name: `${TABLE}_tenant_isolation`, cmd: "ALL", permissive: "PERMISSIVE",
    roles: "{public}", qual: predicate, with_check: predicate,
  }]);
  assert.deepEqual(actual.triggers, [{
    name: IMMUTABLE,
    enabled: "O",
    definition: `CREATE TRIGGER ${IMMUTABLE} BEFORE DELETE OR UPDATE ON public.${TABLE} FOR EACH ROW EXECUTE FUNCTION ${IMMUTABLE}()`,
  }]);
}

test("T-CV-drill atualiza o prefixo com processo legado e confere constraints e paridade final", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const sql = readFileSync(path.join(MIGRATIONS, MIGRATION, "migration.sql"), "utf8").trim();
  assert.match(sql, /^BEGIN;[\s\S]*\bCOMMIT;$/);
  assert.doesNotMatch(sql, /\bGRANT\b/i);

  const full = new Client({ connectionString: url });
  const databaseName = `cte_route_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(url);
  target.pathname = `/${databaseName}`;
  let upgrade: Client | undefined;
  await full.connect();
  try {
    await full.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    deployPrefix(target.href);
    const db = new Client({ connectionString: target.href });
    await db.connect();
    upgrade = db;
    assert.deepEqual((await db.query("SELECT to_regclass($1) AS relation", [TABLE])).rows, [{ relation: null }]);
    const tenant = (await db.query<{ id: string }>(
      "INSERT INTO tenants (name, slug) VALUES ('Confirmação fiscal', $1) RETURNING id", [databaseName],
    )).rows[0].id;
    await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    const profile = (await db.query<{ id: string }>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1, 'Perfil fiscal', 'PUBLIC_AGREEMENT') RETURNING id",
      [tenant],
    )).rows[0].id;
    const branch = (await db.query<{ id: string }>(
      "INSERT INTO branches (tenant_id, name, code) VALUES ($1, 'Filial fiscal', 'FISCAL') RETURNING id",
      [tenant],
    )).rows[0].id;
    const yard = (await db.query<{ id: string }>(
      "INSERT INTO yards (tenant_id, name, address, branch_id) VALUES ($1, 'Pátio fiscal', 'Endereço de teste', $2) RETURNING id",
      [tenant, branch],
    )).rows[0].id;
    const process = (await db.query<{ id: string }>(`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
      VALUES ($1, $2, $3, 'TST1A23', 'ACTIVE_CUSTODY', now(), 'Órgão de teste')
      RETURNING id
    `, [tenant, profile, yard])).rows[0].id;
    const actor = randomUUID();
    const readProcess = () => db.query("SELECT to_jsonb(p) AS snapshot FROM impound_processes p WHERE tenant_id = $1 AND id = $2",
      [tenant, process]);
    const before = (await readProcess()).rows;
    assert.equal(before.length, 1);

    deploy(target.href);
    // Migração posterior pode acrescentar coluna opcional: ela nasce vazia, e tudo o que já existia fica igual.
    const [after] = (await readProcess()).rows as Array<{ snapshot: Record<string, unknown> }>;
    const original = (before[0] as { snapshot: Record<string, unknown> }).snapshot;
    const added = Object.keys(after!.snapshot).filter((column) => !Object.hasOwn(original, column)).sort();
    assert.deepEqual(added, ["authority_credential_id", "authority_unit_id", "supplier_id", "tow_driver_id"]);
    assert.deepEqual(after!.snapshot, { ...original, authority_credential_id: null, authority_unit_id: null, supplier_id: null, tow_driver_id: null });
    assert.deepEqual((await db.query(`SELECT count(*)::int AS count FROM ${TABLE}`)).rows, [{ count: 0 }]);

    const insert = (version: number, originIbge: string, processId = process, destinationUf = "RS") =>
      db.query(`
        INSERT INTO ${TABLE} (tenant_id, process_id, version, confirmed_by_user_id, confirmed_at,
          origin_city, origin_uf, origin_ibge, destination_city, destination_uf, destination_ibge)
        VALUES ($1, $2, $3, $4, '2026-12-28T09:00:00Z', 'Bom Jesus', 'PI', $5, 'Bom Jesus', $6, '4302502')
      `, [tenant, processId, version, actor, originIbge, destinationUf]);
    assert.equal((await insert(1, "2201908")).rowCount, 1);
    await assert.rejects(insert(2, "220190"), { code: "23514", constraint: `${TABLE}_origin_check` });
    await assert.rejects(insert(2, "2201908", process, "R"), { code: "23514", constraint: `${TABLE}_destination_check` });
    await assert.rejects(insert(0, "2201908"), { code: "23514", constraint: `${TABLE}_version_check` });
    await assert.rejects(insert(2, "2201908", randomUUID()), { code: "23503", constraint: `${TABLE}_process_fkey` });
    await assert.rejects(insert(1, "2201908"), { code: "23505", constraint: `${TABLE}_process_version_key` });
    await assert.rejects(db.query(`UPDATE ${TABLE} SET origin_city = 'Correção'`), { code: "23001" });
    await assert.rejects(db.query(`DELETE FROM ${TABLE}`), { code: "23001" });
    assert.deepEqual((await db.query(`SELECT version, origin_city FROM ${TABLE}`)).rows, [{ version: 1, origin_city: "Bom Jesus" }]);

    const upgraded = await catalog(db);
    assertCatalog(upgraded);
    assert.deepEqual(upgraded, await catalog(full));
  } finally {
    try {
      await upgrade?.end();
      await full.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    } finally {
      await full.end();
    }
  }
});
