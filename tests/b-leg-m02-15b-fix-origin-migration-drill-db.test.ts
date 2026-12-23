// B-LEG-M02-15b-fix (PR-1, R5) — drill da migração 20261213140000_historical_attachment_origin em base própria.
// Molde: tests/b-leg-m02-15a-attachment-vocab-migration-drill-db.test.ts. Base _ref (migração completa) e base _main
// (todas menos esta), cópias por TEMPLATE, falha injetada por prefixo, teardown com DROP DATABASE … WITH (FORCE).
// O texto do migration.sql é a fonte: mutar o arquivo muta o drill. Dado só sintético.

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

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATION = "20261213140000_historical_attachment_origin";
const TABLE = "historical_attachments";
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const SENTENCE_COUNT = 11;
const UNIQUE_INDEX = "historical_attachments_origin_piece_key";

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

test("B-LEG-M02-15b-fix T-R5-M4: migration is additive, transactional, with no drop or delete", () => {
  const lines = executableLines();
  assert.equal(lines[0]?.trim(), "BEGIN;", "começa com BEGIN");
  assert.equal(lines.at(-1)?.trim(), "COMMIT;", "termina com COMMIT");
  const body = lines.join("\n");
  assert.equal(/\bDROP\b/i.test(body), false, "0 DROP");
  assert.equal(/\bDELETE\s+FROM\b/i.test(body), false, "0 DELETE FROM");
  assert.equal(/role_permissions/i.test(body), false, "0 role_permissions");
  assert.equal(/\bTRUNCATE\b/i.test(body), false, "0 TRUNCATE");
  const statements = rawStatements().filter((statement) => !isTransactionControl(statement));
  assert.equal(statements.length, SENTENCE_COUNT, `${SENTENCE_COUNT} sentenças entre BEGIN e COMMIT (achei ${statements.length})`);
});

if (!connectionString) {
  test("B-LEG-M02-15b-fix T-R5-M1..M6 (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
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
  const errorText = (error: unknown): string => `${(error as { code?: string }).code ?? ""} ${(error as Error).message ?? ""} ${JSON.stringify(error, Object.getOwnPropertyNames(error ?? {}))}`;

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
    const name = `${baseName}_m02orig_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 55);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);

    const refName = `${name}_ref`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${refName}" TEMPLATE template0`);
    extraDatabases.add(refName);
    const refDeploy = runPrisma(["migrate", "deploy"], null, ROOT, databaseUrlFor(refName));
    assert.equal(refDeploy.status, 0, `deploy completo da base _ref: ${cliTail(refDeploy)}`);

    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "m0215origin-drill-"));
    tempDirs.add(tempRoot);
    const migrationsDir = path.join(tempRoot, "migrations");
    mkdirSync(migrationsDir);
    const sourceDir = path.join(ROOT, "prisma", "migrations");
    const entries = readdirSync(sourceDir);
    assert.ok(entries.includes(MIGRATION), "a migração do bloco existe no repositório");
    for (const entry of entries) {
      // E-02 (crit3): montar `_main` só com entradas anteriores a esta migração — assim a migração de `variant`
      // (posterior) não entra em `_main` e não tenta DROP do índice de 6 colunas que a base sem esta migração não tem.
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
    assert.equal(await columnExists(mainDb, "source_key"), false, "a base _main não tem a coluna source_key");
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

  /** Executa o texto inteiro da migração direto no banco (protocolo simples), devolvendo o erro nomeado do servidor. */
  async function runRawMigration(url: string): Promise<{ code?: string; constraint?: string; column?: string; message: string }> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query(migrationSql());
      return { message: "sem erro" };
    } catch (error) {
      const failure = error as { code?: string; constraint?: string; column?: string; message: string };
      await client.query("ROLLBACK").catch(() => undefined);
      return { code: failure.code, constraint: failure.constraint, column: failure.column, message: failure.message };
    } finally {
      await client.end();
    }
  }

  async function createFromTemplate(admin: PrismaClient, name: string, template: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
        extraDatabases.add(name);
        return;
      } catch (error) {
        if (attempt >= 20 || !/being accessed by other users/.test(errorText(error))) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  async function seedRecord(db: PrismaClient, tag: string, sourceSystem = "drill-synthetic"): Promise<{ tenantId: string; recordId: string; sourceKey: string }> {
    const slug = `m0215orig-${tag}-${randomUUID().slice(0, 8)}`;
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    const sourceKey = `synthetic-${tag}-${randomUUID().slice(0, 8)}`;
    const [record] = (await db.$queryRawUnsafe(
      `INSERT INTO historical_records
         (tenant_id, source_system, source_table, source_key, record_class, period_state, payload, payload_schema_version)
       VALUES ($1::uuid, $2, 'vistoriacarro', $3, 'historical', 'historical', '{}'::jsonb, 'vistoriacarro@1')
       RETURNING id`,
      tenant!.id,
      sourceSystem,
      sourceKey,
    )) as Array<{ id: string }>;
    return { tenantId: tenant!.id, recordId: record!.id, sourceKey };
  }

  function insertLegacyAttachment(
    db: PrismaClient,
    input: { tenantId: string; recordId: string | null; table?: string; column: string; kind: string; status: string },
  ): Promise<number> {
    const stored = input.status === "stored";
    return db.$executeRawUnsafe(
      `INSERT INTO historical_attachments
         (tenant_id, historical_record_id, source_table, source_column, kind, status,
          storage_provider, storage_key, checksum_sha256, size_bytes)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10)`,
      input.tenantId,
      input.recordId,
      input.table ?? "vistoriacarro",
      input.column,
      input.kind,
      input.status,
      stored ? "local" : null,
      stored ? `${input.tenantId}/synthetic/${randomUUID()}` : null,
      stored ? "a".repeat(64) : null,
      stored ? 4 : null,
    );
  }

  test("B-LEG-M02-15b-fix T-R5-M1: origin unique index has the exact full indexdef; checks and FK by name", async () => {
    const { admin, refName } = await drill();
    const db = createPrismaClient(databaseUrlFor(refName));
    try {
      const [index] = await db.$queryRawUnsafe<Array<{ def: string; unique: boolean }>>(
        `SELECT pg_get_indexdef(i.indexrelid)::text AS def, i.indisunique AS unique
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`,
        UNIQUE_INDEX,
      );
      assert.ok(index, "o índice único de origem existe");
      assert.equal(index!.unique, true);
      assert.equal(
        normalize(index!.def),
        'CREATE UNIQUE INDEX historical_attachments_origin_piece_key ON public.historical_attachments USING btree (tenant_id, source_system, source_table, source_key, source_column, piece_role, variant)',
      );
      const names = await objectNames(db);
      for (const constraint of [
        "historical_attachments_piece_role_chk",
        "historical_attachments_stage_chk",
        "historical_attachments_placement_chk",
        "historical_attachments_tenant_id_process_id_fkey",
      ]) {
        assert.ok(names.constraints.includes(constraint), `constraint ${constraint}`);
      }
      assert.ok(names.indexes.includes("historical_attachments_tenant_id_process_id_idx"));
      const [fk] = await db.$queryRawUnsafe<Array<{ def: string }>>(
        `SELECT pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conname = 'historical_attachments_tenant_id_process_id_fkey'`,
      );
      assert.match(normalize(fk!.def), /FOREIGN KEY \(tenant_id, process_id\) REFERENCES impound_processes\(tenant_id, id\) ON UPDATE CASCADE ON DELETE RESTRICT/);
      for (const column of ["source_system", "source_key", "piece_role"]) {
        const [row] = await db.$queryRawUnsafe<Array<{ is_nullable: string }>>(
          `SELECT is_nullable::text FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
          TABLE,
          column,
        );
        assert.equal(row!.is_nullable, "NO", `${column} NOT NULL`);
      }
    } finally {
      await db.$disconnect();
    }
    void admin;
  });

  test("B-LEG-M02-15b-fix T-R5-M2: piece role and placement checks reject invalid rows", async () => {
    const { refName } = await drill();
    const db = createPrismaClient(databaseUrlFor(refName));
    try {
      const { tenantId, recordId, sourceKey } = await seedRecord(db, "m2");
      const insert = (pieceRole: string, stage: string | null, position: string | null, column: string) =>
        db.$executeRawUnsafe(
          `INSERT INTO historical_attachments
             (tenant_id, historical_record_id, source_system, source_table, source_key, source_column, piece_role, kind, status, stage, position)
           VALUES ($1::uuid, $2::uuid, 'drill-synthetic', 'vistoriacarro', $3, $4, $5, 'photo', 'missing', $6, $7)`,
          tenantId,
          recordId,
          sourceKey,
          column,
          pieceRole,
          stage,
          position,
        );
      const expectCheck = async (run: Promise<unknown>, constraint: string) => {
        let caught: unknown;
        try {
          await run;
        } catch (error) {
          caught = error;
        }
        assert.ok(caught !== undefined, `esperava a violação de ${constraint}`);
        const text = errorText(caught);
        assert.ok(text.includes("23514") && text.includes(constraint), `esperava 23514 ${constraint}, veio ${text.slice(0, 300)}`);
      };
      await expectCheck(insert("legacy_base64", null, null, "c_role"), "historical_attachments_piece_role_chk");
      await expectCheck(insert("photo", "ENTRY", null, "c_stage_only"), "historical_attachments_placement_chk");
      await expectCheck(insert("photo", null, "1", "c_pos_only"), "historical_attachments_placement_chk");
      await expectCheck(insert("photo", "OUTRA", "1", "c_stage_value"), "historical_attachments_stage_chk");
      assert.equal(await insert("photo", "ENTRY", "1", "c_ok"), 1, "etapa + posição válidas passam");
      assert.equal(await insert("photo", null, null, "c_ok_null"), 1, "ambas nulas passam");
    } finally {
      await db.$disconnect();
    }
  });

  test("B-LEG-M02-15b-fix T-R5-M3: any prefix failure rolls back without residue", async () => {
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
        for (const column of ["source_system", "source_key", "piece_role", "process_id", "stage", "position", "content_type"]) {
          assert.equal(await columnExists(db, column), false, `k=${k}: coluna ${column} não sobra`);
        }
        const names = await objectNames(db);
        assert.equal(names.indexes.includes(UNIQUE_INDEX), false, `k=${k}: índice único não sobra`);
        assert.equal(names.constraints.some((c) => c.startsWith("historical_attachments_piece_role") || c.endsWith("_process_id_fkey")), false);
        assert.deepEqual(await migrationRows(db), { total: 1, failed: 1, finished: 0, rolled_back: 0 }, `k=${k}: 1 linha falha em _prisma_migrations`);

        writeFileSync(migrationFile, cleanMigration);
        const resolved = runPrisma(["migrate", "resolve", "--rolled-back", MIGRATION], configPath, tempRoot, url);
        assert.equal(resolved.status, 0, `k=${k}: resolve --rolled-back: ${cliTail(resolved)}`);
        const redeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.equal(redeploy.status, 0, `k=${k}: redeploy converge: ${cliTail(redeploy)}`);
        assert.equal(await columnExists(db, "source_key"), true, `k=${k}: coluna existe após convergir`);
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

  test("B-LEG-M02-15b-fix T-R5-M5: duplicate origin or orphan row aborts the migration and rolls back", async () => {
    const { admin, name, mainName, configPath, tempRoot } = await drill();
    const migrationFile = path.join(tempRoot, "migrations", MIGRATION, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    writeFileSync(migrationFile, readFileSync(MIGRATION_FILE, "utf8"));

    // (a) pendente + stored da mesma origem (assinatura): duplicata pelo índice único.
    const dupName = `${name}_dup`;
    await createFromTemplate(admin, dupName, mainName);
    let db = createPrismaClient(databaseUrlFor(dupName));
    try {
      const { tenantId, recordId } = await seedRecord(db, "m5dup");
      await insertLegacyAttachment(db, { tenantId, recordId, column: "vi_assinatura", kind: "legacy_base64", status: "pending_ingestion" });
      await insertLegacyAttachment(db, { tenantId, recordId, column: "vi_assinatura", kind: "signature", status: "stored" });
      const failed = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(dupName));
      assert.notEqual(failed.status, 0, "duplicata de origem derruba a migração");
      const named = await runRawMigration(databaseUrlFor(dupName));
      assert.equal(named.constraint, UNIQUE_INDEX, `o erro do banco nomeia o índice (${named.message})`);
      assert.equal(named.code, "23505");
      assert.equal(await columnExists(db, "source_key"), false, "sem resíduo: a coluna não sobra");
      assert.equal((await objectNames(db)).indexes.includes(UNIQUE_INDEX), false, "sem resíduo: o índice não sobra");
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dupName}" WITH (FORCE)`);
      extraDatabases.delete(dupName);
    }

    // (b) linha sem registro de origem: NOT NULL de source_key falha e recua.
    const orphanName = `${name}_orphan`;
    await createFromTemplate(admin, orphanName, mainName);
    db = createPrismaClient(databaseUrlFor(orphanName));
    try {
      const { tenantId } = await seedRecord(db, "m5orf");
      await insertLegacyAttachment(db, { tenantId, recordId: null, column: "vi_foto", kind: "photo", status: "missing" });
      const failed = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(orphanName));
      assert.notEqual(failed.status, 0, "linha sem registro derruba a migração");
      const named = await runRawMigration(databaseUrlFor(orphanName));
      assert.equal(named.code, "23502", `o erro do banco é NOT NULL (${named.message})`);
      assert.ok(named.column === "source_system" || named.column === "source_key", `coluna NOT NULL da origem (${named.column})`);
      assert.equal(await columnExists(db, "source_key"), false, "sem resíduo: a coluna não sobra");
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${orphanName}" WITH (FORCE)`);
      extraDatabases.delete(orphanName);
    }
  });

  test("B-LEG-M02-15b-fix T-R5-M6: backfill derives origin and role from the record", async () => {
    const { admin, name, mainName, configPath, tempRoot } = await drill();
    const migrationFile = path.join(tempRoot, "migrations", MIGRATION, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    writeFileSync(migrationFile, readFileSync(MIGRATION_FILE, "utf8"));

    const copyName = `${name}_bf`;
    await createFromTemplate(admin, copyName, mainName);
    const db = createPrismaClient(databaseUrlFor(copyName));
    try {
      const { tenantId, recordId, sourceKey } = await seedRecord(db, "m6", "legacy-synthetic-sys");
      const cases = [
        { column: "vi_assinatura", kind: "legacy_base64", status: "pending_ingestion", role: "signature" },
        { column: "vi_ass_cliente", kind: "signature", status: "missing", role: "signature" },
        { column: "ms_mensagem", kind: "legacy_base64", status: "pending_ingestion", role: "message_body" },
        { column: "vi_foto1", kind: "photo", status: "missing", role: "photo" },
        { column: "vi_pdf", kind: "pdf", status: "missing", role: "pdf" },
      ];
      for (const item of cases) await insertLegacyAttachment(db, { tenantId, recordId, column: item.column, kind: item.kind, status: item.status });
      const deploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(copyName));
      assert.equal(deploy.status, 0, `deploy com dado: ${cliTail(deploy)}`);
      const rows = await db.$queryRawUnsafe<Array<{ source_column: string; piece_role: string; source_system: string; source_key: string }>>(
        `SELECT source_column, piece_role, source_system, source_key FROM historical_attachments WHERE tenant_id = $1::uuid ORDER BY source_column`,
        tenantId,
      );
      assert.equal(rows.length, cases.length);
      for (const item of cases) {
        const row = rows.find((candidate) => candidate.source_column === item.column);
        assert.ok(row, `linha ${item.column}`);
        assert.equal(row!.piece_role, item.role, `${item.column} -> ${item.role}`);
        assert.equal(row!.source_system, "legacy-synthetic-sys");
        assert.equal(row!.source_key, sourceKey);
      }
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
      extraDatabases.delete(copyName);
    }
  });
}
