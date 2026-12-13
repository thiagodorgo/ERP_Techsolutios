// B-LEG-M02-15b-fix — drill da migração 20261213000000_legacy_m02_media_placement em base própria.
// Molde: tests/b-leg-m02-15a-migration-drill-db.test.ts. Confere objetos pelo nome e pelo texto inteiro,
// atomicidade por prefixo e ausência de DROP/DELETE.

import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATION = "20261213000000_legacy_m02_media_placement";
const TABLE = "legacy_m02_media_counters";
const ATTACHMENT_TABLE = "historical_attachments";

const sqlPath = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const sql = readFileSync(sqlPath, "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

test(`B-LEG-M02-15b-fix T-FIX-M1: placement migration objects by name and full indexdef`, () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;", "começa com BEGIN");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;", "termina com COMMIT");
  assert.equal(bodyStatements().length, 16, "16 sentenças no corpo");

  assert.ok(sql.includes(`ALTER TABLE "${ATTACHMENT_TABLE}"`), "ALTER historical_attachments presente");
  assert.ok(sql.includes(`ADD COLUMN "process_id" UUID`), "coluna process_id");
  assert.ok(sql.includes(`ADD COLUMN "stage" TEXT`), "coluna stage");
  assert.ok(sql.includes(`ADD COLUMN "position" TEXT`), "coluna position");
  assert.ok(sql.includes(`CREATE TABLE "${TABLE}"`), "CREATE TABLE counters presente");

  const mustHaveIndexes = [
    `"${ATTACHMENT_TABLE}_tenant_id_process_id_idx"`,
    `"${TABLE}_tenant_id_id_key"`,
    `"${TABLE}_tenant_id_process_id_idx"`,
    `"${TABLE}_tenant_id_historical_record_id_idx"`,
    `"${TABLE}_tenant_id_import_batch_id_idx"`,
  ];
  for (const index of mustHaveIndexes) assert.ok(sql.includes(index), `índice ${index} presente`);

  const fks = [
    `"${ATTACHMENT_TABLE}_tenant_id_process_id_fkey"`,
    `"${TABLE}_tenant_id_fkey"`,
    `"${TABLE}_tenant_id_process_id_fkey"`,
    `"${TABLE}_tenant_id_historical_record_id_fkey"`,
    `"${TABLE}_tenant_id_import_batch_id_fkey"`,
  ];
  for (const fk of fks) assert.ok(sql.includes(fk), `FK ${fk} presente`);
  const fkStatements = bodyStatements().filter((s) => s.includes("ADD CONSTRAINT") && s.includes("FOREIGN KEY"));
  assert.equal(fkStatements.length, 5, "5 sentenças de ADD CONSTRAINT FOREIGN KEY");
  assert.ok(fkStatements.every((s) => s.endsWith("ON DELETE RESTRICT ON UPDATE CASCADE")));
});

test(`B-LEG-M02-15b-fix T-FIX-M2: counters table has RLS enabled forced and one tenant policy`, () => {
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`));
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`));
  assert.ok(sql.includes(`CREATE POLICY "${TABLE}_tenant_isolation" ON "${TABLE}"`));
  assert.ok(sql.includes("app.current_tenant_id"));
});

test(`B-LEG-M02-15b-fix T-FIX-M4: migration is additive with no drop`, () => {
  assert.ok(!sql.includes("DROP"), "sem DROP");
  assert.ok(!/DELETE\s+(FROM|TABLE)/i.test(sql), "sem DELETE FROM/TABLE");
  assert.ok(!sql.includes("role_permissions"), "sem role_permissions");
});

if (!connectionString) {
  test("B-LEG-M02-15b-fix migration drill exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.LOG_LEVEL = "silent";

  const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

  test(`B-LEG-M02-15b-fix T-FIX-M1: catálogo real confere colunas, índices e FKs pelo texto inteiro`, async () => {
    const db = createPrismaClient(connectionString!);
    try {
      const counterIndexes = await db.$queryRawUnsafe<Array<{ name: string; def: string; is_unique: boolean }>>(
        `SELECT c.relname::text AS name, pg_get_indexdef(i.indexrelid)::text AS def, i.indisunique AS is_unique
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = $1::regclass ORDER BY c.relname`,
        TABLE,
      );
      assert.deepEqual(
        counterIndexes.map((row) => `${row.name}|${row.is_unique}|${normalize(row.def)}`),
        [
          `${TABLE}_origin_key|true|CREATE UNIQUE INDEX ${TABLE}_origin_key ON public.${TABLE} USING btree (tenant_id, source_system, source_table, source_key, counter_column)`,
          `${TABLE}_pkey|true|CREATE UNIQUE INDEX ${TABLE}_pkey ON public.${TABLE} USING btree (id)`,
          `${TABLE}_tenant_id_historical_record_id_idx|false|CREATE INDEX ${TABLE}_tenant_id_historical_record_id_idx ON public.${TABLE} USING btree (tenant_id, historical_record_id)`,
          `${TABLE}_tenant_id_id_key|true|CREATE UNIQUE INDEX ${TABLE}_tenant_id_id_key ON public.${TABLE} USING btree (tenant_id, id)`,
          `${TABLE}_tenant_id_import_batch_id_idx|false|CREATE INDEX ${TABLE}_tenant_id_import_batch_id_idx ON public.${TABLE} USING btree (tenant_id, import_batch_id)`,
          `${TABLE}_tenant_id_process_id_idx|false|CREATE INDEX ${TABLE}_tenant_id_process_id_idx ON public.${TABLE} USING btree (tenant_id, process_id)`,
        ],
        "counter índices pelo nome e indexdef inteiro normalizado",
      );

      const attachmentIndex = await db.$queryRawUnsafe<Array<{ name: string; def: string; is_unique: boolean }>>(
        `SELECT c.relname::text AS name, pg_get_indexdef(i.indexrelid)::text AS def, i.indisunique AS is_unique
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = $1::regclass AND c.relname = 'historical_attachments_tenant_id_process_id_idx'`,
        ATTACHMENT_TABLE,
      );
      assert.deepEqual(
        attachmentIndex.map((row) => `${row.name}|${row.is_unique}|${normalize(row.def)}`),
        [`historical_attachments_tenant_id_process_id_idx|false|CREATE INDEX historical_attachments_tenant_id_process_id_idx ON public.historical_attachments USING btree (tenant_id, process_id)`],
      );

      const fks = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(
        `SELECT conname::text AS name, pg_get_constraintdef(oid)::text AS def FROM pg_constraint
          WHERE conrelid = $1::regclass AND contype = 'f' ORDER BY conname`,
        TABLE,
      );
      assert.deepEqual(
        fks.map((row) => `${row.name}|${normalize(row.def)}`),
        [
          `${TABLE}_tenant_id_fkey|FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT`,
          `${TABLE}_tenant_id_historical_record_id_fkey|FOREIGN KEY (tenant_id, historical_record_id) REFERENCES historical_records(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
          `${TABLE}_tenant_id_import_batch_id_fkey|FOREIGN KEY (tenant_id, import_batch_id) REFERENCES legacy_import_batches(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
          `${TABLE}_tenant_id_process_id_fkey|FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
        ],
        "counter FKs pelo nome e constraintdef inteiro normalizado",
      );

      const rls = await db.$queryRawUnsafe<Array<{ rls: boolean; force: boolean; policies: number; using_count: number; check_count: number }>>(
        `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname
                  AND p.qual LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS using_count,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname
                  AND p.with_check LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS check_count
           FROM pg_class c WHERE c.relkind='r' AND c.relname = $1`,
        TABLE,
      );
      assert.deepEqual(rls, [{ rls: true, force: true, policies: 1, using_count: 1, check_count: 1 }]);
    } finally {
      await db.$disconnect();
    }
  });

  // ── T-FIX-M3 — atomicidade por prefixo, no molde do drill da 15a ──

  const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
  const SENTENCE_COUNT = 16;
  const INJECTED_FAILURE = `ALTER TABLE "drill_nao_existe" ADD COLUMN "x" INT`;

  const migrationSql = (): string => readFileSync(MIGRATION_FILE, "utf8").replace(/\r\n/g, "\n");
  const isTransactionControl = (statement: string): boolean => /^(BEGIN|COMMIT)$/i.test(statement);

  function drillRawStatements(): string[] {
    return migrationSql()
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .split(/;\s*\n/)
      .map((statement) => statement.replace(/;\s*$/, "").trim())
      .filter(Boolean);
  }

  function drillUpStatements(): string[] {
    const raw = drillRawStatements();
    assert.equal(raw[0], "BEGIN");
    assert.equal(raw.at(-1), "COMMIT");
    const statements = raw.slice(1, -1);
    assert.equal(statements.length, SENTENCE_COUNT, `esperadas ${SENTENCE_COUNT} sentenças (achei ${statements.length})`);
    assert.ok(!statements.some(isTransactionControl));
    return statements;
  }

  function variantWithFailureAfter(k: number): string {
    const out: string[] = [];
    let ddl = 0;
    for (const statement of drillRawStatements()) {
      out.push(statement);
      if (isTransactionControl(statement)) continue;
      ddl += 1;
      if (ddl === k) out.push(INJECTED_FAILURE);
    }
    assert.equal(ddl, SENTENCE_COUNT);
    assert.equal(out.filter((statement) => statement === INJECTED_FAILURE).length, 1);
    return `${out.map((statement) => `${statement};`).join("\n\n")}\n`;
  }

  type CliResult = { status: number | null; signal: string | null; stdout: string; stderr: string };
  const prismaCliPath = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  function runPrisma(args: string[], configPath: string | null, cwd: string, databaseUrl: string): CliResult {
    const command = configPath ? [prismaCliPath(), ...args, "--config", configPath] : [prismaCliPath(), ...args];
    try {
      const stdout = execFileSync(process.execPath, command, { cwd, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: "pipe", timeout: 900_000 });
      return { status: 0, signal: null, stdout: stdout.toString(), stderr: "" };
    } catch (error) {
      const failure = error as { status?: number | null; signal?: string | null; stdout?: Buffer; stderr?: Buffer };
      return { status: failure.status ?? null, signal: failure.signal ?? null, stdout: failure.stdout?.toString() ?? "", stderr: failure.stderr?.toString() ?? "" };
    }
  }

  const cliTail = (result: CliResult): string => `${result.stdout}\n${result.stderr}`.trim().slice(-600);
  const errorText = (error: unknown): string => `${(error as { code?: string }).code ?? ""} ${(error as Error).message ?? ""}`;

  function databaseUrlFor(name: string): string {
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    return target.toString();
  }

  const tableExistsIn = async (db: PrismaClient, table: string): Promise<boolean> => {
    const rows = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relname=$1`,
      table,
    );
    return rows[0]!.n > 0;
  };

  const columnExistsIn = async (db: PrismaClient, table: string, column: string): Promise<boolean> => {
    const rows = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2`,
      table,
      column,
    );
    return rows[0]!.n > 0;
  };

  async function migrationRows(db: PrismaClient): Promise<{ total: number; failed: number; finished: number; rolled_back: number }> {
    const [row] = await db.$queryRawUnsafe(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS failed,
              count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished,
              count(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
         FROM _prisma_migrations WHERE migration_name = $1`,
      MIGRATION,
    ) as Array<{ total: number; failed: number; finished: number; rolled_back: number }>;
    return { total: row!.total, failed: row!.failed, finished: row!.finished, rolled_back: row!.rolled_back };
  }

  async function catalogSnapshot(db: PrismaClient): Promise<Record<string, unknown>> {
    const counterColumns = await db.$queryRawUnsafe<Array<{ name: string; type: string; nullable: string }>>(
      `SELECT column_name::text AS name, data_type::text AS type, is_nullable::text AS nullable FROM information_schema.columns
        WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
      TABLE,
    );
    const attachmentColumns = await db.$queryRawUnsafe<Array<{ name: string; type: string; nullable: string }>>(
      `SELECT column_name::text AS name, data_type::text AS type, is_nullable::text AS nullable FROM information_schema.columns
        WHERE table_schema='public' AND table_name=$1 AND column_name IN ('process_id','stage','position') ORDER BY column_name`,
      ATTACHMENT_TABLE,
    );
    const indexes = await db.$queryRawUnsafe<Array<{ name: string; unique: boolean; def: string }>>(
      `SELECT c.relname::text AS name, i.indisunique AS unique, pg_get_indexdef(i.indexrelid)::text AS def
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = $1::regclass ORDER BY c.relname`,
      TABLE,
    );
    const fks = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(
      `SELECT conname::text AS name, pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conrelid=$1::regclass AND contype='f' ORDER BY conname`,
      TABLE,
    );
    const rls = await db.$queryRawUnsafe<Array<{ rls: boolean; force: boolean }>>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid=$1::regclass`,
      TABLE,
    );
    return {
      counterColumns: counterColumns.map((row) => `${row.name}|${row.type}|${row.nullable}`),
      attachmentColumns: attachmentColumns.map((row) => `${row.name}|${row.type}|${row.nullable}`),
      indexes: indexes.map((row) => `${row.name}|${row.unique}|${normalize(row.def)}`),
      fks: fks.map((row) => `${row.name}|${normalize(row.def)}`),
      rls: rls.map((row) => `${row.rls}|${row.force}`),
    };
  }

  const extraDatabases = new Set<string>();
  const tempDirs = new Set<string>();
  let adminForTeardown: PrismaClient | undefined;

  type Drill = Awaited<ReturnType<typeof bootstrapDrill>>;
  let drillPromise: Promise<Drill> | undefined;
  const drill = (): Promise<Drill> => (drillPromise ??= bootstrapDrill());

  async function bootstrapDrill() {
    const admin = createPrismaClient(connectionString!);
    adminForTeardown = admin;
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_m02fixdrill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 55);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);

    const refName = `${name}_ref`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${refName}" TEMPLATE template0`);
    extraDatabases.add(refName);
    const refDeploy = runPrisma(["migrate", "deploy"], null, ROOT, databaseUrlFor(refName));
    assert.equal(refDeploy.status, 0, `deploy completo da base _ref: ${cliTail(refDeploy)}`);
    const refDb = createPrismaClient(databaseUrlFor(refName));
    assert.equal(await tableExistsIn(refDb, TABLE), true, "a base _ref tem a tabela do bloco");
    const refSnapshot = await catalogSnapshot(refDb);
    await refDb.$disconnect();

    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "m0215bfix-drill-"));
    tempDirs.add(tempRoot);
    const migrationsDir = path.join(tempRoot, "migrations");
    mkdirSync(migrationsDir);
    const sourceDir = path.join(ROOT, "prisma", "migrations");
    const entries = readdirSync(sourceDir);
    assert.ok(entries.includes(MIGRATION));
    for (const entry of entries) {
      if (entry !== MIGRATION) cpSync(path.join(sourceDir, entry), path.join(migrationsDir, entry), { recursive: true });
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
    assert.equal(await tableExistsIn(mainDb, TABLE), false, "a base _main não tem a tabela do bloco");
    assert.equal(await columnExistsIn(mainDb, ATTACHMENT_TABLE, "process_id"), false, "a base _main não tem a coluna process_id");
    await mainDb.$disconnect();

    return { admin, name, mainName, configPath, tempRoot, refSnapshot };
  }

  after(async () => {
    if (drillPromise) await drillPromise.catch(() => undefined);
    if (adminForTeardown) {
      for (const name of extraDatabases) await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await adminForTeardown.$disconnect();
    }
    for (const dir of tempDirs) {
      await import("node:fs").then((fs) => fs.rmSync(dir, { recursive: true, force: true }));
    }
  });

  test(`B-LEG-M02-15b-fix T-FIX-M3: any prefix failure rolls back without residue`, async () => {
    const { admin, name, mainName, configPath, tempRoot, refSnapshot } = await drill();
    const migrationFile = path.join(tempRoot, "migrations", MIGRATION, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    const cleanMigration = readFileSync(MIGRATION_FILE, "utf8");
    const failures: string[] = [];

    for (let k = 1; k <= SENTENCE_COUNT; k += 1) {
      let copyName = `${name}_k${k}`;
      let db: PrismaClient | undefined;
      try {
        await admin.$executeRawUnsafe(`CREATE DATABASE "${copyName}" TEMPLATE "${mainName}"`);
        extraDatabases.add(copyName);
        const url = databaseUrlFor(copyName);
        writeFileSync(migrationFile, variantWithFailureAfter(k));
        const failed = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.ok(failed.status !== 0, `k=${k}: deploy com falha injetada tinha de sair com ec ≠ 0: ${cliTail(failed)}`);
        db = createPrismaClient(url);
        assert.equal(await tableExistsIn(db, TABLE), false, `k=${k}: a tabela não existe — a transação recuou inteira`);
        assert.equal(await columnExistsIn(db, ATTACHMENT_TABLE, "process_id"), false, `k=${k}: a coluna process_id não existe — a transação recuou inteira`);
        assert.deepEqual(await migrationRows(db), { total: 1, failed: 1, finished: 0, rolled_back: 0 }, `k=${k}: 1 linha falha em _prisma_migrations`);

        writeFileSync(migrationFile, cleanMigration);
        const blocked = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.ok(blocked.status !== 0, `k=${k}: redeploy sobre a falha tinha de sair com ec ≠ 0: ${cliTail(blocked)}`);
        const resolved = runPrisma(["migrate", "resolve", "--rolled-back", MIGRATION], configPath, tempRoot, url);
        assert.equal(resolved.status, 0, `k=${k}: migrate resolve --rolled-back: ${cliTail(resolved)}`);
        const redeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.equal(redeploy.status, 0, `k=${k}: deploy depois do resolve tinha de convergir: ${cliTail(redeploy)}`);
        assert.equal(await tableExistsIn(db, TABLE), true, `k=${k}: a tabela existe depois da convergência`);
        assert.deepEqual(await migrationRows(db), { total: 2, failed: 0, finished: 1, rolled_back: 1 }, `k=${k}: 1 aplicada e 1 revertida`);
        assert.deepEqual(await catalogSnapshot(db), refSnapshot, `k=${k}: catálogo idêntico ao da base _ref`);
      } catch (error) {
        failures.push(`k=${k}: ${(error as Error).message.slice(0, 700)}`);
      } finally {
        await db?.$disconnect();
        await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
        extraDatabases.delete(copyName);
      }
    }

    writeFileSync(migrationFile, cleanMigration);
    assert.deepEqual(failures, [], `prefixos em que a migração não foi atômica:\n${failures.join("\n")}`);
  });
}