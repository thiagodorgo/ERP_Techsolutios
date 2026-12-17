// B-LEG-M14-01C (F3, Emenda B `D-DONO-1612-M14-01C-VARIANTE` opção B) — drill da migração
// 20261216130000_historical_attachments_variant em base própria. Molde:
// tests/b-leg-m02-15b-fix-origin-migration-drill-db.test.ts. Base _ref (migração completa) e base _main
// (todas menos esta), cópias por TEMPLATE, falha injetada por prefixo, teardown com DROP DATABASE … WITH (FORCE).
// O texto do migration.sql é a fonte: mutar o arquivo muta o drill. Dado só sintético.
//
// Cobre o plano (T-18/T-19/T-21/T-22): índice único de 7 colunas + índice parcial `WHERE "variant" IS NULL`,
// coexistência NULL × original × derivative, unicidade das linhas legadas NULL, atomicidade por prefixo e RLS intacta.

import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import type { PrismaClient } from "@prisma/client";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATION = "20261216130000_historical_attachments_variant";
const TABLE = "historical_attachments";
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const SENTENCE_COUNT = 5;
const UNIQUE_INDEX = "historical_attachments_origin_piece_key";
const PARTIAL_INDEX = "historical_attachments_origin_piece_null_key";

const migrationSql = (): string => readFileSync(MIGRATION_FILE, "utf8").replace(/\r\n/g, "\n");
const executableLines = (): string[] =>
  migrationSql()
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("--"));

function rawStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter(Boolean);
}

const isTransactionControl = (statement: string): boolean => /^(BEGIN|COMMIT)$/i.test(statement);
const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

test("B-LEG-M14-01C F3 T-M4: migração é transacional, não-destrutiva, com único DROP (o índice trocado)", () => {
  const lines = executableLines();
  assert.equal(lines[0]?.trim(), "BEGIN;", "começa com BEGIN");
  assert.equal(lines.at(-1)?.trim(), "COMMIT;", "termina com COMMIT");
  const body = lines.join("\n");
  assert.match(body, /SET LOCAL row_security = off;/, "a migração desliga a RLS da sessão antes da DDL");
  assert.equal(/\bDROP\s+TABLE\b/i.test(body), false, "0 DROP TABLE");
  assert.equal(/\bDROP\s+COLUMN\b/i.test(body), false, "0 DROP COLUMN");
  assert.equal(/\bDELETE\s+FROM\b/i.test(body), false, "0 DELETE FROM");
  assert.equal(/\bTRUNCATE\b/i.test(body), false, "0 TRUNCATE");
  const drops = body.match(/\bDROP\b/g) ?? [];
  assert.equal(drops.length, 1, "exatamente 1 DROP — o índice de 6 colunas recriado na sentença seguinte");
  assert.match(body, /DROP INDEX "historical_attachments_origin_piece_key";/, "o único DROP é o do índice anterior");
  const statements = rawStatements().filter((statement) => !isTransactionControl(statement));
  assert.equal(statements.length, SENTENCE_COUNT, `${SENTENCE_COUNT} sentenças entre BEGIN e COMMIT (achei ${statements.length})`);
});

if (!connectionString) {
  test("B-LEG-M14-01C F3 T-18/T-19/T-21/T-22 (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  const extraDatabases = new Set<string>();
  const tempDirs = new Set<string>();
  let adminForTeardown: PrismaClient | undefined;

  type CliResult = { status: number | null; stdout: string; stderr: string };
  const prismaCliPath = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  function runPrisma(args: string[], configPath: string | null, cwd: string, databaseUrl: string): CliResult {
    const command = configPath ? [prismaCliPath(), ...args, "--config", configPath] : [prismaCliPath(), ...args];
    try {
      const stdout = execFileSync(process.execPath, command, { cwd, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: "pipe", timeout: 900_000 });
      return { status: 0, stdout: stdout.toString(), stderr: "" };
    } catch (error) {
      const failure = error as { status?: number | null; stdout?: Buffer; stderr?: Buffer };
      return { status: failure.status ?? null, stdout: failure.stdout?.toString() ?? "", stderr: failure.stderr?.toString() ?? "" };
    }
  }

  const cliTail = (result: CliResult): string => `${result.stdout}\n${result.stderr}`.trim().slice(-900);

  function databaseUrlFor(name: string): string {
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    return target.toString();
  }

  async function columnExists(db: PrismaClient, column: string): Promise<boolean> {
    const rows = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2`,
      TABLE,
      column,
    );
    return rows[0]!.n > 0;
  }

  async function indexDef(db: PrismaClient, name: string): Promise<{ def: string; unique: boolean } | undefined> {
    const [row] = await db.$queryRawUnsafe<Array<{ def: string; unique: boolean }>>(
      `SELECT pg_get_indexdef(i.indexrelid)::text AS def, i.indisunique AS unique
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`,
      name,
    );
    return row;
  }

  async function objectNames(db: PrismaClient): Promise<{ indexes: string[]; constraints: string[] }> {
    const indexes = await db.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT c.relname::text AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = $1::regclass ORDER BY 1`,
      TABLE,
    );
    const constraints = await db.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT conname::text AS name FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY 1`,
      TABLE,
    );
    return { indexes: indexes.map((row) => row.name), constraints: constraints.map((row) => row.name) };
  }

  async function migrationRows(db: PrismaClient): Promise<{ total: number; failed: number; finished: number; rolled_back: number }> {
    const [row] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS failed,
              count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished,
              count(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
         FROM _prisma_migrations WHERE migration_name = $1`,
      MIGRATION,
    )) as Array<{ total: number; failed: number; finished: number; rolled_back: number }>;
    return { total: row!.total, failed: row!.failed, finished: row!.finished, rolled_back: row!.rolled_back };
  }

  type Drill = Awaited<ReturnType<typeof bootstrapDrill>>;
  let drillPromise: Promise<Drill> | undefined;
  const drill = (): Promise<Drill> => (drillPromise ??= bootstrapDrill());

  async function bootstrapDrill() {
    const admin = createPrismaClient(connectionString!);
    adminForTeardown = admin;
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_m14cvar_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 55);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);

    const refName = `${name}_ref`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${refName}" TEMPLATE template0`);
    extraDatabases.add(refName);
    const refDeploy = runPrisma(["migrate", "deploy"], null, ROOT, databaseUrlFor(refName));
    assert.equal(refDeploy.status, 0, `deploy completo da base _ref: ${cliTail(refDeploy)}`);

    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "m14cvariant-drill-"));
    tempDirs.add(tempRoot);
    const migrationsDir = path.join(tempRoot, "migrations");
    mkdirSync(migrationsDir);
    const sourceDir = path.join(ROOT, "prisma", "migrations");
    const entries = readdirSync(sourceDir);
    assert.ok(entries.includes(MIGRATION), "a migração do bloco existe no repositório");
    for (const entry of entries) {
      // `_main` = todas as migrações anteriores a esta; a de `variant` (a última) fica de fora e a base _main
      // conserva o índice de 6 colunas (alvo do DROP da migração) sem a coluna `variant`.
      if (entry < MIGRATION) cpSync(path.join(sourceDir, entry), path.join(migrationsDir, entry), { recursive: true });
    }
    const configPath = path.join(tempRoot, "prisma.config.mjs");
    const prismaConfigModule = createRequire(path.join(ROOT, "package.json")).resolve("prisma/config");
    writeFileSync(
      configPath,
      [
        `import * as prismaConfig from ${JSON.stringify(pathToFileURL(prismaConfigModule).href)};`,
        `const defineConfig = prismaConfig.defineConfig ?? prismaConfig.default?.defineConfig;`,
        `export default defineConfig({`,
        `  schema: ${JSON.stringify(path.join(ROOT, "prisma/schema.prisma"))},`,
        `  migrations: { path: ${JSON.stringify(migrationsDir)} },`,
        `  datasource: { url: process.env.DATABASE_URL },`,
        `});`,
        "",
      ].join("\n"),
    );

    const mainName = `${name}_main`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${mainName}" TEMPLATE template0`);
    extraDatabases.add(mainName);
    const mainDeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(mainName));
    assert.equal(mainDeploy.status, 0, `deploy da base _main: ${cliTail(mainDeploy)}`);
    const mainDb = createPrismaClient(databaseUrlFor(mainName));
    assert.equal(await columnExists(mainDb, "variant"), false, "a base _main não tem a coluna variant");
    const mainUnique = await indexDef(mainDb, UNIQUE_INDEX);
    assert.ok(mainUnique?.unique === true, "a base _main ainda tem o índice único de 6 colunas (alvo do DROP)");
    assert.doesNotMatch(normalize(mainUnique!.def), /variant/, "o índice da base _main ainda é de 6 colunas");
    await mainDb.$disconnect();

    return { admin, name, mainName, refName, configPath, tempRoot };
  }

  after(async () => {
    if (drillPromise) await drillPromise.catch(() => undefined);
    if (adminForTeardown) {
      for (const name of extraDatabases) await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await adminForTeardown.$disconnect();
    }
    for (const dir of tempDirs) {
      const startedAt = Date.now();
      for (;;) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch (error) {
          if (Date.now() - startedAt > 60_000) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }
  });

  async function createFromTemplate(admin: PrismaClient, name: string, template: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
        extraDatabases.add(name);
        return;
      } catch (error) {
        if (attempt >= 20 || !/being accessed by other users/.test(`${(error as Error).message}`)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  async function seedRecord(db: PrismaClient, tag: string): Promise<{ tenantId: string; recordId: string; sourceKey: string }> {
    const slug = `m14cvar-${tag}-${randomUUID().slice(0, 8)}`;
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    const sourceKey = `synthetic-${tag}-${randomUUID().slice(0, 8)}`;
    const [record] = (await db.$queryRawUnsafe(
      `INSERT INTO historical_records
         (tenant_id, source_system, source_table, source_key, record_class, period_state, payload, payload_schema_version)
       VALUES ($1::uuid, 'drill-synthetic', 'vistoriacarro', $2, 'historical', 'historical', '{}'::jsonb, 'vistoriacarro@1')
       RETURNING id`,
      tenant!.id,
      sourceKey,
    )) as Array<{ id: string }>;
    return { tenantId: tenant!.id, recordId: record!.id, sourceKey };
  }

  /** Insere uma linha de mídia com a `variant` controlada (NULL = linha legada) via pg nativo, para capturar
   *  o erro nomeado do servidor (código 23505 + nome do índice), sem as perdas do driver ORM. */
  function insertVariant(
    client: pg.Client,
    input: { tenantId: string; recordId: string; sourceKey: string; column: string; variant: string | null },
  ): Promise<{ ok: boolean; code?: string; constraint?: string }> {
    return client
      .query(
        `INSERT INTO historical_attachments
           (tenant_id, historical_record_id, source_system, source_table, source_key, source_column, piece_role, variant, kind, status)
         VALUES ($1::uuid, $2::uuid, 'drill-synthetic', 'vistoriacarro', $3, $4, 'photo', $5::text, 'photo', 'missing')`,
        [input.tenantId, input.recordId, input.sourceKey, input.column, input.variant],
      )
      .then(() => ({ ok: true }))
      .catch((error: { code?: string; constraint?: string }) => ({ ok: false, code: error.code, constraint: error.constraint }));
  }

  test("B-LEG-M14-01C F3 T-18/19-M1: índices único e parcial com o indexdef exato; variant anulável; sem CHECK de banco", async () => {
    const { admin, refName } = await drill();
    const db = createPrismaClient(databaseUrlFor(refName));
    try {
      const unique = await indexDef(db, UNIQUE_INDEX);
      assert.ok(unique, "o índice único de 7 colunas existe");
      assert.equal(unique!.unique, true);
      assert.equal(
        normalize(unique!.def),
        'CREATE UNIQUE INDEX historical_attachments_origin_piece_key ON public.historical_attachments USING btree (tenant_id, source_system, source_table, source_key, source_column, piece_role, variant)',
      );
      const partial = await indexDef(db, PARTIAL_INDEX);
      assert.ok(partial, "o índice parcial de NULL existe");
      assert.equal(partial!.unique, true);
      assert.equal(
        normalize(partial!.def),
        'CREATE UNIQUE INDEX historical_attachments_origin_piece_null_key ON public.historical_attachments USING btree (tenant_id, source_system, source_table, source_key, source_column, piece_role) WHERE (variant IS NULL)',
      );
      const [column] = await db.$queryRawUnsafe<Array<{ is_nullable: string }>>(
        `SELECT is_nullable::text FROM information_schema.columns WHERE table_name = $1 AND column_name = 'variant'`,
        TABLE,
      );
      assert.equal(column!.is_nullable, "YES", "variant é anulável (linha legada = NULL)");
      const checks = await db.$queryRawUnsafe<Array<{ def: string }>>(
        `SELECT pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'`,
        TABLE,
      );
      for (const check of checks) {
        assert.doesNotMatch(normalize(check.def), /variant/, `nenhum CHECK de banco cita variant (limite da decisão; achado: ${check.def})`);
      }
    } finally {
      await db.$disconnect();
    }
    void admin;
  });

  test("B-LEG-M14-01C F3 T-18 (CA-18): variantes distintas coexistem; variante repetida é barrada pelo índice de 7 colunas", async () => {
    const { admin, name, mainName, configPath, tempRoot } = await drill();
    const migrationFile = path.join(tempRoot, "migrations", MIGRATION, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    writeFileSync(migrationFile, readFileSync(MIGRATION_FILE, "utf8"));

    const copyName = `${name}_t18`;
    await createFromTemplate(admin, copyName, mainName);
    const url = databaseUrlFor(copyName);
    const db = createPrismaClient(url);
    try {
      const deploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
      assert.equal(deploy.status, 0, `deploy com variante: ${cliTail(deploy)}`);
      const { tenantId, recordId, sourceKey } = await seedRecord(db, "t18");

      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        assert.equal((await insertVariant(client, { tenantId, recordId, sourceKey, column: "c_shared", variant: null })).ok, true, "linha legada NULL passa");
        assert.equal((await insertVariant(client, { tenantId, recordId, sourceKey, column: "c_shared", variant: "original" })).ok, true, "'original' passa");
        assert.equal((await insertVariant(client, { tenantId, recordId, sourceKey, column: "c_shared", variant: "derivative" })).ok, true, "'derivative' passa");
        const dup = await insertVariant(client, { tenantId, recordId, sourceKey, column: "c_shared", variant: "original" });
        assert.equal(dup.ok, false, "variante repetida é barrada");
        assert.equal(dup.code, "23505", "o erro do banco é de unicidade");
        assert.equal(dup.constraint, UNIQUE_INDEX, `o erro nomeia o índice de 7 colunas (constraint=${dup.constraint})`);
        const count = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM historical_attachments WHERE tenant_id = $1::uuid`, [tenantId]);
        assert.equal(count.rows[0]!.n, 3, "3 linhas coexistem (NULL + original + derivative)");
      } finally {
        await client.end();
      }
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
      extraDatabases.delete(copyName);
    }
  });

  test("B-LEG-M14-01C F3 T-19 (CA-19): linha legada NULL é única via índice parcial; replay de NULL não duplica", async () => {
    const { admin, name, mainName, configPath, tempRoot } = await drill();
    const migrationFile = path.join(tempRoot, "migrations", MIGRATION, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    writeFileSync(migrationFile, readFileSync(MIGRATION_FILE, "utf8"));

    const copyName = `${name}_t19`;
    await createFromTemplate(admin, copyName, mainName);
    const url = databaseUrlFor(copyName);
    const db = createPrismaClient(url);
    try {
      const deploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
      assert.equal(deploy.status, 0, `deploy com variante: ${cliTail(deploy)}`);
      const { tenantId, recordId, sourceKey } = await seedRecord(db, "t19");

      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        const insertNull = (column: string) => insertVariant(client, { tenantId, recordId, sourceKey, column, variant: null });
        assert.equal((await insertNull("c_legacy")).ok, true, "primeira linha NULL passa");
        const dup = await insertNull("c_legacy");
        assert.equal(dup.ok, false, "replay da mesma origem NULL é barrado (idempotência)");
        assert.equal(dup.code, "23505");
        assert.equal(dup.constraint, PARTIAL_INDEX, `o erro nomeia o índice parcial (constraint=${dup.constraint})`);
        assert.equal((await insertVariant(client, { tenantId, recordId, sourceKey, column: "c_original", variant: "original" })).ok, true, "NULL coexiste com variante não-nula");
        const nullRows = await client.query<{ n: number; all_null: boolean }>(
          `SELECT count(*)::int AS n, bool_and("variant" IS NULL) AS all_null FROM historical_attachments WHERE tenant_id = $1::uuid AND source_column = 'c_legacy'`,
          [tenantId],
        );
        assert.equal(nullRows.rows[0]!.n, 1, "replay não deixa sobrar a linha legada NULL");
        assert.equal(nullRows.rows[0]!.all_null, true, "a linha legada segue com variant NULL");
      } finally {
        await client.end();
      }
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
      extraDatabases.delete(copyName);
    }
  });

  test("B-LEG-M14-01C F3 T-21 (CA-21): qualquer prefixo falho recua sem resíduo e o redeploy converge", async () => {
    const { admin, name, mainName, configPath, tempRoot } = await drill();
    const migrationFile = path.join(tempRoot, "migrations", MIGRATION, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    const cleanMigration = readFileSync(MIGRATION_FILE, "utf8");
    const failures: string[] = [];

    function variantWithFailureAfter(k: number): string {
      const out: string[] = [];
      let ddl = 0;
      for (const statement of rawStatements()) {
        out.push(statement);
        if (isTransactionControl(statement)) continue;
        ddl += 1;
        if (ddl === k) out.push(`ALTER TABLE "drill_nao_existe" ADD COLUMN "x" INT`);
      }
      assert.equal(ddl, SENTENCE_COUNT);
      return `${out.map((statement) => `${statement};`).join("\n\n")}\n`;
    }

    for (let k = 1; k <= SENTENCE_COUNT; k += 1) {
      const copyName = `${name}_k${k}`;
      let db: PrismaClient | undefined;
      try {
        await createFromTemplate(admin, copyName, mainName);
        const url = databaseUrlFor(copyName);
        writeFileSync(migrationFile, variantWithFailureAfter(k));
        const failed = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.ok(failed.status !== 0, `k=${k}: deploy com falha injetada tinha de sair com ec != 0`);
        db = createPrismaClient(url);
        assert.equal(await columnExists(db, "variant"), false, `k=${k}: coluna variant não sobra`);
        const names = await objectNames(db);
        assert.equal(names.indexes.includes(PARTIAL_INDEX), false, `k=${k}: índice parcial não sobra`);
        const unique = await indexDef(db, UNIQUE_INDEX);
        assert.ok(unique, `k=${k}: o índice de 6 colunas continua presente (DROP rolou de volta)`);
        assert.doesNotMatch(normalize(unique!.def), /variant/, `k=${k}: o índice segue de 6 colunas (a versão de 7 não sobra)`);
        assert.deepEqual(await migrationRows(db), { total: 1, failed: 1, finished: 0, rolled_back: 0 }, `k=${k}: 1 linha falha em _prisma_migrations`);

        writeFileSync(migrationFile, cleanMigration);
        const resolved = runPrisma(["migrate", "resolve", "--rolled-back", MIGRATION], configPath, tempRoot, url);
        assert.equal(resolved.status, 0, `k=${k}: resolve --rolled-back: ${cliTail(resolved)}`);
        const redeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.equal(redeploy.status, 0, `k=${k}: redeploy converge: ${cliTail(redeploy)}`);
        assert.equal(await columnExists(db, "variant"), true, `k=${k}: coluna variant existe após convergir`);
        const convergedNames = await objectNames(db);
        assert.equal(convergedNames.indexes.includes(PARTIAL_INDEX), true, `k=${k}: índice parcial existe após convergir`);
        assert.match(normalize((await indexDef(db, UNIQUE_INDEX))!.def), /variant/, `k=${k}: o índice converge para 7 colunas`);
      } catch (error) {
        failures.push(`k=${k}: ${(error as Error).message.slice(0, 600)}`);
      } finally {
        await db?.$disconnect();
        await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
        extraDatabases.delete(copyName);
      }
    }
    writeFileSync(migrationFile, cleanMigration);
    assert.deepEqual(failures, [], `prefixos em que a migração não foi atômica:\n${failures.join("\n")}`);
  });

  test("B-LEG-M14-01C F3 T-22 (CA-22): RLS ENABLE/FORCE + policy de tenant; papel NOSUPERUSER NOBYPASSRLS isolado por variante", async () => {
    const { refName } = await drill();
    const url = databaseUrlFor(refName);
    const db = createPrismaClient(url);
    try {
      // Catálogo do RLS: ENABLE + FORCE e a policy pelo nome E pelo texto completo (USING/WITH CHECK
      // casando `app.current_tenant_id`) — matar o ENABLE/FORCE ou a policy inverte este assert (vermelho de M-22).
      const [rls] = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
        `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass`,
        TABLE,
      );
      assert.equal(rls!.relrowsecurity, true, "ROW LEVEL SECURITY ENABLE");
      assert.equal(rls!.relforcerowsecurity, true, "FORCE ROW LEVEL SECURITY");
      const [policy] = await db.$queryRawUnsafe<
        Array<{ present: number; usingOk: number; withCheckOk: number }>
      >(
        `SELECT
           count(*)::int AS present,
           count(*) FILTER (WHERE qual IS NOT NULL AND qual::text LIKE '%app.current_tenant_id%')::int AS "usingOk",
           count(*) FILTER (WHERE with_check IS NOT NULL AND with_check::text LIKE '%app.current_tenant_id%')::int AS "withCheckOk"
         FROM pg_policies
         WHERE schemaname = 'public' AND tablename = $1 AND policyname = 'historical_attachments_tenant_isolation'`,
        TABLE,
      );
      assert.deepEqual(
        policy,
        { present: 1, usingOk: 1, withCheckOk: 1 },
        "a policy de tenant segue presente e casa app.current_tenant_id no USING e no WITH CHECK",
      );

      const a = await seedRecord(db, "t22a");
      const b = await seedRecord(db, "t22b");

      const role = await createEphemeralRole(db, url);
      try {
        const [posture] = (await role.client.$queryRawUnsafe(
          `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
        )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
        assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel efêmero é NOSUPERUSER NOBYPASSRLS");

        // Sem concessão vinda desta migração: o papel alcança a tabela pelo privilégio padrão de esquema.
        const [privilegio] = (await role.client.$queryRawUnsafe(
          `SELECT has_table_privilege(current_user, 'public.historical_attachments', 'SELECT') AS le,
                  has_table_privilege(current_user, 'public.historical_attachments', 'INSERT') AS grava`,
        )) as Array<{ le: boolean; grava: boolean }>;
        assert.deepEqual(privilegio, { le: true, grava: true }, "o papel lê e grava sem concessão da migração");

        // Sem contexto de organização, o RLS FORÇADO devolve 0 linha (o papel não vê por cima da política).
        const semContexto = (await role.client.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM historical_attachments`,
        )) as Array<{ n: number }>;
        assert.equal(semContexto[0]!.n, 0, "sem contexto, o RLS FORÇADO devolve 0 linha");

        // Sob o contexto da organização dona, o papel grava a variante 'original' e lê a linha de volta.
        await withTenantRls(role.client, a.tenantId, async (tx) => {
          await tx.$executeRawUnsafe(
            `INSERT INTO historical_attachments
               (tenant_id, historical_record_id, source_system, source_table, source_key, source_column, piece_role, variant, kind, status)
             VALUES ($1::uuid, $2::uuid, 'drill-synthetic', 'vistoriacarro', $3, 'c_variant', 'photo', 'original', 'photo', 'missing')`,
            a.tenantId,
            a.recordId,
            a.sourceKey,
          );
          const [n] = (await tx.$queryRawUnsafe(
            `SELECT count(*)::int AS n FROM historical_attachments`,
          )) as Array<{ n: number }>;
          assert.equal(n!.n, 1, "com o contexto A, lê a linha recém-gravada com variant");
        });

        // A coluna nova não abre travessia: sob o contexto de B a linha de A continua invisível.
        const sobB = await withTenantRls(role.client, b.tenantId, async (tx) => {
          const [n] = (await tx.$queryRawUnsafe(
            `SELECT count(*)::int AS n FROM historical_attachments`,
          )) as Array<{ n: number }>;
          return n!.n;
        });
        assert.equal(sobB, 0, "com o contexto B, a linha de A é invisível (variant não abre travessia entre organizações)");
      } finally {
        await role.drop();
      }
    } finally {
      await db.$disconnect();
    }
  });
}