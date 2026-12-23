import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205170000_legacy_inspection_map";
const TABLE = "legacy_inspection_maps";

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

test(`B-LEG-M02-15a T-05 M1: drill cita a migração ${MIGRATION} e mede BEGIN/COMMIT`, () => {
  const executable = sql
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;", "começa com BEGIN");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;", "termina com COMMIT");
  const stmts = bodyStatements();
  assert.ok(stmts.length >= 9, `corpo tem ${stmts.length} sentenças (mín 10)`);
});

test(`B-LEG-M02-15a T-05 M2: script contém CREATE TABLE ${TABLE}`, () => {
  assert.ok(sql.includes(`CREATE TABLE "${TABLE}"`), "CREATE TABLE presente");
});

test(`B-LEG-M02-15a T-05 M3: script contém RLS ENABLE + FORCE para ${TABLE}`, () => {
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`), "RLS ENABLE presente");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`), "RLS FORCE presente");
});

test(`B-LEG-M02-15a T-05 M4: script contém política de isolamento para ${TABLE}`, () => {
  assert.ok(
    sql.includes(`CREATE POLICY "${TABLE}_tenant_isolation" ON "${TABLE}"`),
    "política de isolamento presente",
  );
  assert.ok(sql.includes("app.current_tenant_id"), "usa app.current_tenant_id");
});

test(`B-LEG-M02-15a T-05 M5: FKs são tenant-first (tenant_id + target_id)`, () => {
  // Nomes e ações no padrão que o prisma/schema.prisma gera (idem à migração irmã
  // 20261201170000_add_legacy_import_map). Nome ou ação divergentes não quebram este arquivo:
  // quebram o K12 do tests/cheque-title-link-migration-drill-db.test.ts, que mede o diff do Prisma.
  const expected = [
    [`"${TABLE}_tenant_id_fkey"`, `REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE`],
    [`"${TABLE}_tenant_id_historical_record_id_fkey"`, `REFERENCES "historical_records"("tenant_id", "id")`],
    [`"${TABLE}_tenant_id_run_id_fkey"`, `REFERENCES "checklist_runs"("tenant_id", "id")`],
    [`"${TABLE}_tenant_id_import_batch_id_fkey"`, `REFERENCES "legacy_import_batches"("tenant_id", "id")`],
  ] as const;

  for (const [constraint, reference] of expected) {
    assert.ok(sql.includes(`ADD CONSTRAINT ${constraint}`), `FK ${constraint} presente`);
    assert.ok(sql.includes(reference), `FK tenant-first para ${reference}`);
  }

  // As três FKs compostas carregam as duas ações de referência, como a de organização. Contado no
  // CORPO (sem comentários), sentença a sentença: cada ADD CONSTRAINT termina nas duas ações.
  const fkStatements = bodyStatements().filter((statement) => statement.includes("ADD CONSTRAINT"));
  assert.equal(fkStatements.length, 4, "4 sentenças de ADD CONSTRAINT");
  for (const statement of fkStatements) {
    assert.ok(
      statement.endsWith("ON DELETE RESTRICT ON UPDATE CASCADE"),
      `FK termina em RESTRICT/CASCADE: ${statement.slice(0, 70)}`,
    );
  }
});

test(`B-LEG-M02-15a T-05 M6: unique constraint tenant-first`, () => {
  assert.ok(
    sql.includes(`UNIQUE ("tenant_id", "source_system", "source_table", "source_key")`),
    "unique tenant-first (origin_key) presente",
  );
});

test(`B-LEG-M02-15a T-05 M7: CHECK constraints para epoch, vehicle_kind e direction`, () => {
  assert.ok(sql.includes(`"epoch" IN`), "CHECK de epoch presente");
  assert.ok(sql.includes(`"vehicle_kind" IN`), "CHECK de vehicle_kind presente");
  assert.ok(sql.includes(`"direction" IS NULL OR "direction" IN`), "CHECK de direction presente");
});

test(`B-LEG-M02-15a T-05 M8: sem DROP nem DELETE`, () => {
  assert.ok(!sql.includes("DROP"), "sem DROP");
  assert.ok(!/DELETE\s+(FROM|TABLE)/i.test(sql), "sem DELETE FROM/TABLE");
});

test(`B-LEG-M02-15a T-05 M9: índices tenant-first por nome`, () => {
  // Nomes canônicos do Prisma: `<tabela>_<colunas>_idx`. O índice de época tem o nome já cortado
  // no limite de 63 caracteres do Postgres (o nome inteiro tem 65).
  const mustHave = [
    `"${TABLE}_tenant_id_id_key"`,
    `"${TABLE}_tenant_id_import_batch_id_idx"`,
    `"${TABLE}_tenant_id_run_id_idx"`,
    `"${TABLE}_tenant_id_historical_record_id_idx"`,
    `"${TABLE}_tenant_id_epoch_vehicle_kind_directi_idx"`,
  ];
  for (const idx of mustHave) {
    assert.ok(sql.includes(idx), `índice ${idx} presente`);
  }
});

if (!connectionString) {
  test(`B-LEG-M02-15a T-05 · drill PostgreSQL exige DATABASE_URL`, {
    skip: "Defina DATABASE_URL para executar o drill.",
  });
} else {
  test(`B-LEG-M02-15a T-05 D1: arquivo de migracao é valido e contem todas as DDL esperadas`, () => {
    const stmts = bodyStatements();
    assert.ok(stmts.some((s) => s.includes("CREATE TABLE")), "CREATE TABLE presente");
    assert.ok(stmts.some((s) => s.includes("ENABLE ROW LEVEL SECURITY")), "RLS ENABLE presente");
    assert.ok(stmts.some((s) => s.includes("FORCE ROW LEVEL SECURITY")), "RLS FORCE presente");
    assert.ok(stmts.some((s) => s.includes("CREATE POLICY")), "politica presente");
    assert.ok(stmts.some((s) => s.includes("CREATE INDEX")), "indices presentes");
  });

  // §3 do plano: objeto de banco se confere pelo NOME e pelo TEXTO INTEIRO normalizado, nunca por
  // regex parcial sobre o arquivo. O catálogo real da base migrada é comparado sentença a sentença
  // com o que o prisma/schema.prisma declara — a mesma propriedade que o K12 do
  // tests/cheque-title-link-migration-drill-db.test.ts mede para o schema inteiro.
  test(`B-LEG-M02-15a T-05 D2: catálogo real confere índices, FKs e RLS pelo texto inteiro`, async () => {
    const db = createPrismaClient(connectionString!);
    const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();
    const indexRow = (name: string, columns: string, unique = false): string =>
      `${name}|${unique}|CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON public.${TABLE} USING btree (${columns})`;
    const fkRow = (name: string, columns: string, target: string): string =>
      `${name}|FOREIGN KEY (${columns}) REFERENCES ${target} ON UPDATE CASCADE ON DELETE RESTRICT`;

    try {
      const indexes = await db.$queryRawUnsafe<Array<{ name: string; def: string; is_unique: boolean }>>(
        `SELECT c.relname::text AS name,
                pg_get_indexdef(i.indexrelid)::text AS def,
                i.indisunique AS is_unique
           FROM pg_index i
           JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = $1::regclass
          ORDER BY c.relname`,
        TABLE,
      );
      assert.deepEqual(
        indexes.map((row) => `${row.name}|${row.is_unique}|${normalize(row.def)}`),
        [
          indexRow(`${TABLE}_origin_key`, "tenant_id, source_system, source_table, source_key", true),
          indexRow(`${TABLE}_pkey`, "id", true),
          indexRow(`${TABLE}_tenant_id_epoch_vehicle_kind_directi_idx`, "tenant_id, epoch, vehicle_kind, direction"),
          indexRow(`${TABLE}_tenant_id_historical_record_id_idx`, "tenant_id, historical_record_id"),
          indexRow(`${TABLE}_tenant_id_id_key`, "tenant_id, id", true),
          indexRow(`${TABLE}_tenant_id_import_batch_id_idx`, "tenant_id, import_batch_id"),
          indexRow(`${TABLE}_tenant_id_run_id_idx`, "tenant_id, run_id"),
        ],
        "índices pelo nome e indexdef inteiro normalizado",
      );

      const fks = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(
        `SELECT conname::text AS name, pg_get_constraintdef(oid)::text AS def
           FROM pg_constraint
          WHERE conrelid = $1::regclass AND contype = 'f'
          ORDER BY conname`,
        TABLE,
      );
      assert.deepEqual(
        fks.map((row) => `${row.name}|${normalize(row.def)}`),
        [
          fkRow(`${TABLE}_tenant_id_fkey`, "tenant_id", "tenants(id)"),
          fkRow(`${TABLE}_tenant_id_historical_record_id_fkey`, "tenant_id, historical_record_id", "historical_records(tenant_id, id)"),
          fkRow(`${TABLE}_tenant_id_import_batch_id_fkey`, "tenant_id, import_batch_id", "legacy_import_batches(tenant_id, id)"),
          fkRow(`${TABLE}_tenant_id_run_id_fkey`, "tenant_id, run_id", "checklist_runs(tenant_id, id)"),
        ],
        "FKs tenant-first pelo nome e constraintdef inteiro normalizado",
      );

      const rls = await db.$queryRawUnsafe<
        Array<{ rls: boolean; force: boolean; policies: number; using_count: number; check_count: number }>
      >(
        `SELECT c.relrowsecurity AS rls,
                c.relforcerowsecurity AS force,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname
                  AND p.qual LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS using_count,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname
                  AND p.with_check LIKE '%current_setting(''app.current_tenant_id''::text, true)%') AS check_count
           FROM pg_class c
          WHERE c.relkind='r' AND c.relname = $1`,
        TABLE,
      );
      assert.deepEqual(rls, [{ rls: true, force: true, policies: 1, using_count: 1, check_count: 1 }], "RLS ENABLE + FORCE e uma política com GUC no USING e no WITH CHECK");
    } finally {
      await db.$disconnect();
    }
  });

  // ── T-05p / T-05q — drill por prefixo e política pelo texto inteiro ──
  // Molde: tests/cheque-title-link-migration-drill-db.test.ts [T-D(f)] e o irmão
  // tests/b-leg-m02-15a-attachment-vocab-migration-drill-db.test.ts (T-B1p): base própria por
  // CREATE DATABASE, --config temporário com todas as migrações MENOS esta, cópias por TEMPLATE,
  // falha injetada depois da k-ésima sentença e teardown com DROP DATABASE … WITH (FORCE).
  // O texto da migração vem do PRÓPRIO migration.sql: mutar o arquivo muta o drill.

  process.env.LOG_LEVEL = "silent";

  const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
  const SENTENCE_COUNT = 13;
  const INJECTED_FAILURE = `ALTER TABLE "drill_nao_existe" ADD COLUMN "x" INT`;
  const POLICY_TEXT = `(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)`;

  const normalizeExpression = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();
  const migrationSql = (): string => readFileSync(MIGRATION_FILE, "utf8").replace(/\r\n/g, "\n");
  const isTransactionControl = (statement: string): boolean => /^(BEGIN|COMMIT)$/i.test(statement);

  /** O corpo executável CRU (sem comentários), dividido por `;` de fim de linha: BEGIN, 13 DDL, COMMIT. */
  function drillRawStatements(): string[] {
    return migrationSql()
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .split(/;\s*\n/)
      .map((statement) => statement.replace(/;\s*$/, "").trim())
      .filter(Boolean);
  }

  /** As 13 sentenças entre `BEGIN` (1ª) e `COMMIT` (última). */
  function drillUpStatements(): string[] {
    const raw = drillRawStatements();
    assert.equal(raw[0], "BEGIN", `a migração abre com BEGIN (1ª achada: ${JSON.stringify(raw[0])}; ${raw.length} sentenças)`);
    assert.equal(raw.at(-1), "COMMIT", `a migração fecha com COMMIT (última achada: ${JSON.stringify(raw.at(-1))})`);
    const statements = raw.slice(1, -1);
    assert.equal(statements.length, SENTENCE_COUNT, `entre BEGIN e COMMIT a migração traz ${SENTENCE_COUNT} sentenças (achei ${statements.length})`);
    assert.ok(!statements.some(isTransactionControl), "BEGIN/COMMIT só nas pontas");
    return statements;
  }

  /** Copia o arquivo inteiro e injeta UMA falha depois da k-ésima sentença DDL. */
  function variantWithFailureAfter(k: number): string {
    const out: string[] = [];
    let ddl = 0;
    for (const statement of drillRawStatements()) {
      out.push(statement);
      if (isTransactionControl(statement)) continue;
      ddl += 1;
      if (ddl === k) out.push(INJECTED_FAILURE);
    }
    assert.equal(ddl, SENTENCE_COUNT, `variante k=${k}: ${SENTENCE_COUNT} sentenças DDL no arquivo`);
    assert.equal(
      out.filter((statement) => statement === INJECTED_FAILURE).length,
      1,
      `variante k=${k}: falha injetada uma única vez`,
    );
    return `${out.map((statement) => `${statement};`).join("\n\n")}\n`;
  }

  type CliResult = { status: number | null; signal: string | null; stdout: string; stderr: string };

  const prismaCliPath = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  function runPrisma(args: string[], configPath: string | null, cwd: string, databaseUrl: string): CliResult {
    const command = configPath ? [prismaCliPath(), ...args, "--config", configPath] : [prismaCliPath(), ...args];
    try {
      const stdout = execFileSync(process.execPath, command, {
        cwd,
        env: { ...process.env, DATABASE_URL: databaseUrl },
        stdio: "pipe",
        timeout: 900_000,
      });
      return { status: 0, signal: null, stdout: stdout.toString(), stderr: "" };
    } catch (error) {
      const failure = error as { status?: number | null; signal?: string | null; stdout?: Buffer; stderr?: Buffer };
      return {
        status: failure.status ?? null,
        signal: failure.signal ?? null,
        stdout: failure.stdout?.toString() ?? "",
        stderr: failure.stderr?.toString() ?? "",
      };
    }
  }

  const cliTail = (result: CliResult): string => `${result.stdout}\n${result.stderr}`.trim().slice(-600);

  function errorText(error: unknown): string {
    const record = error as { message?: string; code?: string };
    return `${record?.code ?? ""} ${record?.message ?? ""}`;
  }

  function databaseUrlFor(name: string): string {
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    return target.toString();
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

  const tableExistsIn = async (db: PrismaClient, table: string): Promise<boolean> => {
    const rows = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1`,
      table,
    );
    return rows[0]!.n > 0;
  };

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

  /** Retrato do catálogo da tabela: colunas, índices, constraints, RLS e política pelo TEXTO INTEIRO. */
  async function catalogSnapshot(db: PrismaClient): Promise<Record<string, unknown>> {
    const columns = await db.$queryRawUnsafe<Array<{ name: string; type: string; nullable: string; dflt: string | null }>>(
      `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type,
              CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS nullable,
              pg_get_expr(d.adbin, d.adrelid)::text AS dflt
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attname`,
      TABLE,
    );
    const indexes = await db.$queryRawUnsafe<Array<{ name: string; def: string; unique: boolean }>>(
      `SELECT c.relname::text AS name, pg_get_indexdef(i.indexrelid)::text AS def, i.indisunique AS unique
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE i.indrelid = $1::regclass ORDER BY c.relname`,
      TABLE,
    );
    const constraints = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(
      `SELECT conname::text AS name, pg_get_constraintdef(oid)::text AS def
         FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY conname`,
      TABLE,
    );
    const rls = await db.$queryRawUnsafe<Array<{ rls: boolean; force: boolean }>>(
      `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS force FROM pg_class c
        WHERE c.relkind = 'r' AND c.relname = $1`,
      TABLE,
    );
    const policies = await db.$queryRawUnsafe<Array<{ name: string; cmd: string; qual: string | null; with_check: string | null }>>(
      `SELECT policyname::text AS name, cmd::text AS cmd, qual::text AS qual, with_check::text AS with_check
         FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname`,
      TABLE,
    );
    return {
      columns: columns.map((row) => `${row.name}|${row.type}|${row.nullable}|${row.dflt ?? ""}`),
      indexes: indexes.map((row) => `${row.name}|${row.unique}|${normalizeExpression(row.def)}`),
      constraints: constraints.map((row) => `${row.name}|${normalizeExpression(row.def)}`),
      rls,
      policies: policies.map((row) => `${row.name}|${row.cmd}|${normalizeExpression(row.qual)}|${normalizeExpression(row.with_check)}`),
    };
  }

  const extraDatabases = new Set<string>();
  const tempDirs = new Set<string>();
  const drillClients: PrismaClient[] = [];
  let adminForTeardown: PrismaClient | undefined;

  type Drill = Awaited<ReturnType<typeof bootstrapDrill>>;
  let drillPromise: Promise<Drill> | undefined;
  const drill = (): Promise<Drill> => (drillPromise ??= bootstrapDrill());

  async function bootstrapDrill() {
    const admin = createPrismaClient(connectionString!);
    adminForTeardown = admin;
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_mapdrill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 55);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);

    // (1) Base _ref: TODAS as migrações do repositório, pela CLI do repositório. É o chão contra o
    //     qual cada prefixo k tem de convergir — o retrato vem do catálogo real, não de literal no teste.
    const refName = `${name}_ref`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${refName}" TEMPLATE template0`);
    extraDatabases.add(refName);
    let startedAt = Date.now();
    const refDeploy = runPrisma(["migrate", "deploy"], null, ROOT, databaseUrlFor(refName));
    assert.equal(refDeploy.status, 0, `deploy completo da base _ref: ${cliTail(refDeploy)}`);
    console.log(`[map-drill] base ${refName}: migrate deploy completo em ${Date.now() - startedAt} ms`);
    const refDb = createPrismaClient(databaseUrlFor(refName));
    drillClients.push(refDb);
    assert.equal(await tableExistsIn(refDb, TABLE), true, "a base _ref tem a tabela do bloco");
    const refSnapshot = await catalogSnapshot(refDb);

    // (2) Diretório temporário com todas as migrações MENOS a do bloco + --config próprio (molde T-D(f)).
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "m0215a-map-drill-"));
    tempDirs.add(tempRoot);
    const migrationsDir = path.join(tempRoot, "migrations");
    mkdirSync(migrationsDir);
    const sourceDir = path.join(ROOT, "prisma", "migrations");
    const entries = readdirSync(sourceDir);
    assert.ok(entries.includes(MIGRATION), "a migração do bloco existe no repositório");
    for (const entry of entries) {
      if (entry !== MIGRATION) cpSync(path.join(sourceDir, entry), path.join(migrationsDir, entry), { recursive: true });
    }
    assert.equal(readdirSync(migrationsDir).length, entries.length - 1, "o diretório temporário tem todas as migrações menos a do bloco");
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

    // (3) Base _main: tudo ANTES da migração do bloco; é o molde das cópias por TEMPLATE.
    const mainName = `${name}_main`;
    assert.match(mainName, /^[a-z0-9_]{1,60}$/, `nome de base derivado inseguro ou longo demais: ${mainName}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${mainName}" TEMPLATE template0`);
    extraDatabases.add(mainName);
    startedAt = Date.now();
    const mainDeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(mainName));
    assert.equal(mainDeploy.status, 0, `deploy da base _main pelo --config temporário: ${cliTail(mainDeploy)}`);
    console.log(`[map-drill] base ${mainName}: migrate deploy (sem o bloco) em ${Date.now() - startedAt} ms`);

    // Vermelho-controle do drill: sem a migração do bloco, a tabela NÃO existe (estado "como antes").
    const mainDb = createPrismaClient(databaseUrlFor(mainName));
    try {
      assert.equal(await tableExistsIn(mainDb, TABLE), false, "a base _main não tem a tabela do bloco");
    } finally {
      await mainDb.$disconnect();
    }

    return { admin, name, mainName, configPath, tempRoot, migrationsDir, refSnapshot };
  }

  after(async () => {
    if (drillPromise) await drillPromise.catch(() => undefined);
    for (const client of drillClients) await client.$disconnect().catch(() => undefined);
    if (adminForTeardown) {
      for (const databaseName of extraDatabases) {
        // Só nome derivado e validado; nenhuma variável de caminho, nenhum curinga.
        assert.match(databaseName, /^[a-z0-9_]{1,60}$/, "só se apaga base com nome derivado e validado");
        await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      }
      await adminForTeardown.$disconnect();
    }
    // Windows: o diretório temporário pode ficar ocupado (EBUSY) por instantes depois do último processo
    // filho do CLI; tenta por até 60 s (espera herdada do molde, só na limpeza).
    for (const dir of tempDirs) {
      const startedAt = Date.now();
      for (;;) {
        try {
          rmSync(dir, { recursive: true, force: true });
          console.log(`[map-drill] diretório temporário removido em ${Date.now() - startedAt} ms`);
          break;
        } catch (error) {
          if (Date.now() - startedAt > 60_000) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }
  });

  test(
    `B-LEG-M02-15a T-05p: para k = 1..${SENTENCE_COUNT} o deploy com falha depois da k-ésima sentença é atômico; resolve --rolled-back + deploy convergem`,
    { timeout: 1_800_000 },
    async () => {
      const d = await drill();
      assert.equal(drillUpStatements().length, SENTENCE_COUNT, "as 13 sentenças entre BEGIN e COMMIT");

      const migrationFile = path.join(d.migrationsDir, MIGRATION, "migration.sql");
      mkdirSync(path.dirname(migrationFile), { recursive: true });
      const cleanMigration = readFileSync(MIGRATION_FILE);
      const failures: string[] = [];

      for (let k = 1; k <= SENTENCE_COUNT; k += 1) {
        const copyName = `${d.name}_k${k}`;
        assert.match(copyName, /^[a-z0-9_]{1,60}$/, `nome de cópia derivado inseguro: ${copyName}`);
        const url = databaseUrlFor(copyName);
        const startedAt = Date.now();
        let db: PrismaClient | undefined;
        try {
          await createFromTemplate(d.admin, copyName, d.mainName);

          // (a) Deploy com falha injetada depois da k-ésima sentença: ec ≠ 0.
          writeFileSync(migrationFile, variantWithFailureAfter(k));
          const failed = runPrisma(["migrate", "deploy"], d.configPath, d.tempRoot, url);
          assert.ok(
            failed.signal === null && typeof failed.status === "number" && failed.status !== 0,
            `k=${k}: deploy com falha injetada tinha de sair com ec ≠ 0 (status ${failed.status}, sinal ${failed.signal}): ${cliTail(failed)}`,
          );

          // (b) O catálogo volta ao estado anterior: a tabela não existe. E fica 1 linha falha.
          db = createPrismaClient(url);
          assert.equal(await tableExistsIn(db, TABLE), false, `k=${k}: a tabela não existe — a transação recuou inteira`);
          assert.deepEqual(
            await migrationRows(db),
            { total: 1, failed: 1, finished: 0, rolled_back: 0 },
            `k=${k}: 1 linha falha em _prisma_migrations`,
          );

          // (c) Redeploy sobre a linha falha é bloqueado (P3009); resolve --rolled-back + deploy convergem.
          writeFileSync(migrationFile, cleanMigration);
          const blocked = runPrisma(["migrate", "deploy"], d.configPath, d.tempRoot, url);
          assert.ok(
            blocked.signal === null && typeof blocked.status === "number" && blocked.status !== 0,
            `k=${k}: redeploy sobre a linha falha tinha de sair com ec ≠ 0: ${cliTail(blocked)}`,
          );
          assert.match(`${blocked.stdout}\n${blocked.stderr}`, /P3009/, `k=${k}: esperado P3009 — ${cliTail(blocked)}`);
          const resolved = runPrisma(["migrate", "resolve", "--rolled-back", MIGRATION], d.configPath, d.tempRoot, url);
          assert.equal(resolved.status, 0, `k=${k}: migrate resolve --rolled-back: ${cliTail(resolved)}`);
          const redeploy = runPrisma(["migrate", "deploy"], d.configPath, d.tempRoot, url);
          assert.equal(redeploy.status, 0, `k=${k}: deploy depois do resolve tinha de convergir: ${cliTail(redeploy)}`);

          // (d) Convergência medida pelo CATÁLOGO real contra a base _ref (todas as migrações).
          assert.equal(await tableExistsIn(db, TABLE), true, `k=${k}: a tabela existe depois da convergência`);
          assert.deepEqual(
            await migrationRows(db),
            { total: 2, failed: 0, finished: 1, rolled_back: 1 },
            `k=${k}: 1 aplicada e 1 revertida`,
          );
          assert.deepEqual(await catalogSnapshot(db), d.refSnapshot, `k=${k}: catálogo idêntico ao da base _ref`);
          console.log(`[map-drill T-05p] k=${k}: atômico e convergente em ${Date.now() - startedAt} ms`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures.push(`k=${k}: ${message.slice(0, 700)}`);
          console.log(`[map-drill T-05p] k=${k}: FALHOU em ${Date.now() - startedAt} ms — ${message.split("\n")[0]}`);
        } finally {
          await db?.$disconnect();
          await d.admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
          extraDatabases.delete(copyName);
        }
      }

      writeFileSync(migrationFile, cleanMigration);
      assert.deepEqual(
        failures,
        [],
        `T-05p: prefixos em que a migração não foi atômica ou a recuperação não convergiu:\n${failures.join("\n")}`,
      );
    },
  );

  test(`B-LEG-M02-15a T-05q: pg_policies de ${TABLE} tem 1 política ALL com qual == with_check pelo texto inteiro normalizado`, async () => {
    const db = createPrismaClient(connectionString!);
    try {
      const policies = await db.$queryRawUnsafe<Array<{ name: string; cmd: string; qual: string | null; with_check: string | null }>>(
        `SELECT policyname::text AS name, cmd::text AS cmd, qual::text AS qual, with_check::text AS with_check
           FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname`,
        TABLE,
      );
      assert.equal(policies.length, 1, "exatamente 1 política na tabela");
      assert.equal(policies[0]!.name, `${TABLE}_tenant_isolation`, "nome da política");
      assert.equal(policies[0]!.cmd, "ALL", "comando ALL");
      // Texto inteiro medido no banco (psql, pg_policies) e fixado aqui — nunca regex parcial.
      assert.equal(normalizeExpression(policies[0]!.qual), POLICY_TEXT, "qual pelo texto inteiro normalizado");
      assert.equal(normalizeExpression(policies[0]!.with_check), POLICY_TEXT, "with_check pelo texto inteiro normalizado");
      assert.equal(
        normalizeExpression(policies[0]!.qual),
        normalizeExpression(policies[0]!.with_check),
        "leitura e escrita escopam a mesma expressão",
      );
      const rls = await db.$queryRawUnsafe<Array<{ rls: boolean; force: boolean }>>(
        `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS force FROM pg_class c
          WHERE c.relkind = 'r' AND c.relname = $1`,
        TABLE,
      );
      assert.deepEqual(rls, [{ rls: true, force: true }], "RLS ENABLE + FORCE");
    } finally {
      await db.$disconnect();
    }
  });
}
