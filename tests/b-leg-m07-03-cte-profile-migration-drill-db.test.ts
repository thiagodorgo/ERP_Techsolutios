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

const migration = "20270110134900_add_fiscal_cte_profiles";
const migrations = path.resolve("prisma/migrations");
const resolve = createRequire(import.meta.url).resolve;
const table = "fiscal_cte_profiles";
const relation = "public.fiscal_cte_profiles";

function deploy(url: string, config?: string) {
  execFileSync(process.execPath, [
    resolve("prisma/build/index.js"), "migrate", "deploy", ...(config ? ["--config", config] : []),
  ], { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe", timeout: 900_000 });
}

function deployPrefix(url: string) {
  const root = mkdtempSync(path.join(tmpdir(), "cte-profile-prefix-"));
  const prefix = path.join(root, "migrations");
  mkdirSync(prefix);
  for (const name of readdirSync(migrations)) {
    if (name < migration || name === "migration_lock.toml") {
      cpSync(path.join(migrations, name), path.join(prefix, name), { recursive: true });
    }
  }
  const config = path.join(root, "prisma.config.mjs");
  writeFileSync(config, [
    `import * as lib from ${JSON.stringify(pathToFileURL(resolve("prisma/config")).href)};`,
    "const defineConfig = lib.defineConfig ?? lib.default.defineConfig;",
    `export default defineConfig({ schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))},`,
    `migrations: { path: ${JSON.stringify(prefix)} }, datasource: { url: process.env.DATABASE_URL } });`,
  ].join("\n"));
  deploy(url, config);
}

async function catalog(db: Client) {
  const { rows: constraints } = await db.query(`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY conname COLLATE "C"
  `, [relation]);
  const { rows: indexes } = await db.query(`
    SELECT indexname AS name, indexdef AS definition
    FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname COLLATE "C"
  `, [table]);
  const { rows: triggers } = await db.query(`
    SELECT tgname AS name, tgenabled AS enabled, pg_get_triggerdef(oid) AS definition
    FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname
  `, [relation]);
  const { rows: policies } = await db.query(`
    SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced, p.policyname AS name,
      p.cmd, p.permissive, p.roles::text, p.qual, p.with_check
    FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname AND p.schemaname = 'public'
    WHERE c.oid = $1::regclass ORDER BY p.policyname
  `, [relation]);
  return { constraints, indexes, triggers, policies };
}

function assertCatalog(actual: Awaited<ReturnType<typeof catalog>>) {
  assert.deepEqual(actual.constraints, [
    { name: "fiscal_cte_profiles_cfop_check", definition: "CHECK ((cfop ~ '^[0-9]{4}$'::text))" },
    {
      name: "fiscal_cte_profiles_environment_check",
      definition: "CHECK ((environment = ANY (ARRAY['HOMOLOGATION'::text, 'PRODUCTION'::text])))",
    },
    {
      name: "fiscal_cte_profiles_issuer_fkey",
      definition: "FOREIGN KEY (tenant_id, issuer_setting_id) REFERENCES tenant_fiscal_settings(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    },
    { name: "fiscal_cte_profiles_model_check", definition: "CHECK ((model = 57))" },
    { name: "fiscal_cte_profiles_nature_check", definition: "CHECK ((btrim(nature) <> ''::text))" },
    { name: "fiscal_cte_profiles_pkey", definition: "PRIMARY KEY (id)" },
    { name: "fiscal_cte_profiles_series_check", definition: "CHECK ((series ~ '^[0-9]{1,3}$'::text))" },
    {
      name: "fiscal_cte_profiles_source_ref_check",
      definition: "CHECK (((source_ref ~ '^([A-Za-z0-9_.-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*[.][A-Za-z0-9]+:[1-9][0-9]*$'::text) AND (source_ref !~ '(^|/)[.][.]/'::text)))",
    },
    { name: "fiscal_cte_profiles_status_check", definition: "CHECK ((status = 'DRAFT'::text))" },
    {
      name: "fiscal_cte_profiles_uf_check",
      definition: "CHECK ((uf ~ '^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$'::text))",
    },
    { name: "fiscal_cte_profiles_version_check", definition: "CHECK ((version > 0))" },
  ]);
  assert.deepEqual(actual.indexes, [
    {
      name: "fiscal_cte_profiles_pkey",
      definition: "CREATE UNIQUE INDEX fiscal_cte_profiles_pkey ON public.fiscal_cte_profiles USING btree (id)",
    },
    {
      name: "fiscal_cte_profiles_tenant_version_key",
      definition: "CREATE UNIQUE INDEX fiscal_cte_profiles_tenant_version_key ON public.fiscal_cte_profiles USING btree (tenant_id, version)",
    },
  ]);
  assert.deepEqual(actual.triggers, [{
    name: "fiscal_cte_profiles_immutable", enabled: "O",
    definition: "CREATE TRIGGER fiscal_cte_profiles_immutable BEFORE DELETE OR UPDATE ON public.fiscal_cte_profiles FOR EACH ROW EXECUTE FUNCTION fiscal_cte_profiles_immutable()",
  }]);
  const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(actual.policies, [{
    name: "fiscal_cte_profiles_tenant_isolation", enabled: true, forced: true, cmd: "ALL",
    permissive: "PERMISSIVE", roles: "{public}", qual: predicate, with_check: predicate,
  }]);
}

test("T-Y3-PERFIL-DDL reverte DDL parcial, atualiza o prefixo e confere o catálogo", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const sql = readFileSync(path.join(migrations, migration, "migration.sql"), "utf8").trim();
  assert.match(sql, /^BEGIN;[\s\S]*\bCOMMIT;$/);
  assert.doesNotMatch(sql, /\bGRANT\b/i);

  const full = new Client({ connectionString: url });
  const databaseName = `cte_profile_drill_${randomUUID().replaceAll("-", "")}`;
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
    const assertTableMissing = async () => {
      assert.deepEqual((await db.query("SELECT to_regclass($1) AS relation", [relation])).rows, [{ relation: null }]);
    };
    await assertTableMissing();

    const { rows: [tenant] } = await db.query<{ id: string }>(
      "INSERT INTO tenants (name, slug) VALUES ('Matriz sintética', $1) RETURNING id", [databaseName],
    );
    const { rows: [identity] } = await db.query<{ id: string }>(`
      INSERT INTO tenant_fiscal_settings
        (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref,
          status, effective_from, approved_by, approved_at, created_by)
      VALUES ($1, 'TENANT', '00000000000000', '0000000', 'synthetic-not-a-secret',
        'ACTIVE', DATE '2001-01-01', $2, TIMESTAMPTZ '2001-01-01 00:00:00+00', $2)
      RETURNING id
    `, [tenant.id, randomUUID()]);
    const readIdentity = async () => (await db.query(
      "SELECT to_jsonb(settings) AS snapshot FROM tenant_fiscal_settings settings WHERE tenant_id = $1 AND id = $2",
      [tenant.id, identity.id],
    )).rows;
    const before = await readIdentity();
    assert.equal(before.length, 1);

    const index = sql.indexOf('CREATE UNIQUE INDEX "fiscal_cte_profiles_tenant_version_key"');
    assert.ok(index > 0);
    try {
      await assert.rejects(db.query(`${sql.slice(0, index)}\nSELECT 1 / 0;\n${sql.slice(index)}`), { code: "22012" });
    } finally {
      await db.query("ROLLBACK");
    }
    await assertTableMissing();
    assert.deepEqual(await readIdentity(), before);

    deploy(target.href);
    // As migrações seguintes só acrescentam a configuração do provedor; o que já existia fica igual.
    const provider = {
      provider_code: "NATIONAL", provider_contract_version: "1.02", provider_emitter_id: null,
      provider_environment: "sandbox", provider_fiscal_profile: null, provider_route: "national",
    };
    assert.deepEqual(await readIdentity(), before.map(({ snapshot }) => ({ snapshot: { ...snapshot, ...provider } })));
    assert.deepEqual((await db.query("SELECT count(*)::int AS count FROM fiscal_cte_profiles")).rows, [{ count: 0 }]);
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
