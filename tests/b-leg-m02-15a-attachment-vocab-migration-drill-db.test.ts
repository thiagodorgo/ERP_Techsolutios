// B-LEG-M02-15a (Emenda 4) — drill da migração 20261206190000_historical_attachment_pending_vocabulary.
// Molde: tests/cheque-title-link-migration-drill-db.test.ts — base própria por CREATE DATABASE, --config
// temporário, base _main com todas as migrações menos esta, cópias por TEMPLATE, falha injetada por prefixo,
// teardown com DROP DATABASE … WITH (FORCE). O up e o down vêm do PRÓPRIO migration.sql (corpo e rodapé):
// mutar o arquivo muta o drill. Dado só sintético; nenhum papel/nome de pessoa; nenhuma sentença de catálogo
// de papéis neste arquivo (zero entrada em tests/db-catalog-write-guard.test.ts).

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

import {
  HISTORICAL_ATTACHMENT_KINDS,
  HISTORICAL_ATTACHMENT_STATUSES,
} from "../src/modules/legacy-archive/legacy-archive.types.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATION_NAME = "20261206190000_historical_attachment_pending_vocabulary";
const MIGRATION = `prisma/migrations/${MIGRATION_NAME}/migration.sql`;
const TABLE = "historical_attachments";
const KIND_CHK = "historical_attachments_kind_chk";
const STATUS_CHK = "historical_attachments_status_chk";

if (!connectionString) {
  test("B-LEG-M02-15a T-B1 (drill do vocabulário de anexo pendente em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  type Drill = Awaited<ReturnType<typeof bootstrap>>;
  let drillPromise: Promise<Drill> | undefined;
  const drill = (): Promise<Drill> => (drillPromise ??= bootstrap());
  let createdDatabase: string | undefined;
  let adminForTeardown: any;
  const extraDatabases = new Set<string>();
  const tempDirs = new Set<string>();
  const extraClients: any[] = [];

  async function bootstrap() {
    const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
    adminForTeardown = admin;
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_vocabdrill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 55);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);

    // Base migrada COMPLETA (inclui a migração do bloco): alvo de T-B1a/T-B1b.
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const url = databaseUrlFor(name);
    let startedAt = Date.now();
    execFileSync(process.execPath, [prismaCliPath(), "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: url },
      stdio: "pipe",
      timeout: 900_000,
    });
    console.log(`[vocab-drill] base própria ${name}: migrate deploy em ${Date.now() - startedAt} ms`);
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

    // Diretório temporário com todas as migrações MENOS a do bloco + --config próprio (molde T-D(f)).
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "m0215a-vocab-drill-"));
    tempDirs.add(tempRoot);
    const migrationsDir = path.join(tempRoot, "migrations");
    mkdirSync(migrationsDir);
    const sourceDir = path.join(ROOT, "prisma/migrations");
    const entries = readdirSync(sourceDir);
    assert.ok(entries.includes(MIGRATION_NAME), "a migração do bloco existe no repositório");
    for (const entry of entries) {
      if (entry !== MIGRATION_NAME) cpSync(path.join(sourceDir, entry), path.join(migrationsDir, entry), { recursive: true });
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

    // Base _main: tudo ANTES da migração do bloco (vermelho-controle de T-B1a e molde das cópias).
    const mainName = `${name}_main`;
    assert.match(mainName, /^[a-z0-9_]{1,60}$/, `nome de base derivado inseguro ou longo demais: ${mainName}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${mainName}" TEMPLATE template0`);
    extraDatabases.add(mainName);
    startedAt = Date.now();
    const mainDeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(mainName));
    assert.equal(mainDeploy.status, 0, `deploy da base _main pelo --config temporário: ${cliTail(mainDeploy)}`);
    console.log(`[vocab-drill] base ${mainName}: migrate deploy (sem o bloco) em ${Date.now() - startedAt} ms`);

    // Retrato do estado ANTES: snapshot lido e desconectado (nenhum cliente persistente na base-template).
    const mainDb = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrlFor(mainName) }) });
    let mainSnapshot: ConstraintSnapshot;
    try {
      mainSnapshot = await readConstraintSnapshot(mainDb);
    } finally {
      await mainDb.$disconnect();
    }

    return { admin, db, name, mainName, url, configPath, tempRoot, migrationsDir, mainSnapshot };
  }

  type ConstraintRow = { readonly name: string; readonly def: string };
  type ConstraintSnapshot = {
    readonly all: readonly ConstraintRow[];
    readonly kindDef: string;
    readonly statusDef: string;
    readonly kindValues: readonly string[];
    readonly statusValues: readonly string[];
    readonly convalidated: Readonly<Record<string, boolean>>;
  };

  async function readConstraintSnapshot(db: any): Promise<ConstraintSnapshot> {
    const all = (await db.$queryRawUnsafe(
      `SELECT conname::text AS name, pg_get_constraintdef(c.oid)::text AS def
         FROM pg_constraint c
        WHERE c.conrelid = $1::regclass
        ORDER BY conname`,
      TABLE,
    )) as ConstraintRow[];
    const checks = (await db.$queryRawUnsafe(
      `SELECT conname::text AS name, pg_get_constraintdef(oid)::text AS def, convalidated
         FROM pg_constraint
        WHERE conrelid = $1::regclass AND conname IN ($2, $3)
        ORDER BY conname`,
      TABLE,
      KIND_CHK,
      STATUS_CHK,
    )) as Array<{ name: string; def: string; convalidated: boolean }>;
    const byName = new Map(checks.map((row) => [row.name, row]));
    const kind = byName.get(KIND_CHK);
    const status = byName.get(STATUS_CHK);
    assert.ok(kind && status, "os dois CHECK de vocabulário existem na tabela");
    return {
      all,
      kindDef: kind!.def,
      statusDef: status!.def,
      kindValues: checkValues(kind!.def),
      statusValues: checkValues(status!.def),
      convalidated: { [KIND_CHK]: kind!.convalidated, [STATUS_CHK]: status!.convalidated },
    };
  }

  /** Valores entre aspas de um CHECK `coluna = ANY (ARRAY['a'::text, …])`, em ordem estável. */
  function checkValues(def: string): string[] {
    return [...def.matchAll(/'([^']*)'::text/g)].map((match) => match[1]!).sort();
  }

  after(async () => {
    if (drillPromise) {
      const d = await drillPromise.catch(() => undefined);
      await d?.db.$disconnect();
    }
    for (const client of extraClients) await client.$disconnect().catch(() => undefined);
    if (adminForTeardown) {
      for (const name of extraDatabases) await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      if (createdDatabase) await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    }
    await adminForTeardown?.$disconnect();
    // Windows: o diretório temporário pode ficar ocupado (EBUSY) por instantes depois do último processo filho
    // do CLI; tenta por até 60 s (espera herdada do molde, única permitida pela Emenda 4).
    for (const dir of tempDirs) {
      const startedAt = Date.now();
      for (;;) {
        try {
          rmSync(dir, { recursive: true, force: true });
          console.log(`[vocab-drill] diretório temporário removido em ${Date.now() - startedAt} ms`);
          break;
        } catch (error) {
          if (Date.now() - startedAt > 60_000) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }
  });

  function databaseUrlFor(name: string): string {
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    return target.toString();
  }

  const migrationSql = () => readFileSync(path.join(ROOT, MIGRATION), "utf8").replace(/\r\n/g, "\n");
  const prismaCliPath = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  /** O corpo executável CRU (sem comentários), dividido por `;` de fim de sentença: BEGIN, 4 ALTER, COMMIT. */
  function rawStatements(): string[] {
    const body = migrationSql()
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    return body
      .split(/;\s*\n/)
      .map((statement) => statement.replace(/;\s*$/, "").trim())
      .filter(Boolean);
  }

  const isTransactionControl = (statement: string): boolean => /^(BEGIN|COMMIT)$/i.test(statement);

  /** O UP: as 4 sentenças entre `BEGIN` (1ª) e `COMMIT` (última). */
  function upStatements(): string[] {
    const raw = rawStatements();
    assert.equal(raw[0], "BEGIN", `a migração abre com BEGIN (1ª sentença achada: ${JSON.stringify(raw[0])}; ${raw.length} sentenças)`);
    assert.equal(raw.at(-1), "COMMIT", `a migração fecha com COMMIT (última achada: ${JSON.stringify(raw.at(-1))})`);
    const statements = raw.slice(1, -1);
    assert.equal(statements.length, 4, `entre BEGIN e COMMIT a migração traz 4 sentenças (achei ${statements.length})`);
    assert.ok(!statements.some(isTransactionControl), `BEGIN/COMMIT só nas pontas (achei ${JSON.stringify(raw)})`);
    return statements;
  }

  /** O DOWN: o rodapé comentado `--   <SQL>;` (3+ espaços), na ordem escrita — 4 sentenças (C648-01). */
  function downStatements(): string[] {
    const lines = migrationSql().split("\n");
    const start = lines.findIndex((line) => /^-- down/.test(line));
    assert.ok(start >= 0, "a migração traz o rodapé `-- down`");
    const sql = lines
      .slice(start + 1)
      .filter((line) => /^--\s{2,}\S/.test(line))
      .map((line) => line.replace(/^--\s+/, "").replace(/\s--\s.*$/, "").trimEnd())
      .join("\n");
    const statements = sql
      .split(/;\s*(?:\n|$)/)
      .map((statement) => statement.trim())
      .filter(Boolean);
    assert.equal(statements.length, 4, `o rodapé traz 4 sentenças (achei ${statements.length})`);
    return statements;
  }

  const INJECTED_FAILURE = `ALTER TABLE "drill_nao_existe" ADD COLUMN "x" INT`;

  function variantWithFailureAfter(k: number): string {
    const out: string[] = [];
    let ddl = 0;
    for (const statement of rawStatements()) {
      out.push(statement);
      if (isTransactionControl(statement)) continue;
      ddl += 1;
      if (ddl === k) out.push(INJECTED_FAILURE);
    }
    assert.equal(out.filter((statement) => statement === INJECTED_FAILURE).length, 1, `variante k=${k}: falha injetada uma vez (DDL achadas: ${ddl})`);
    return `${out.map((statement) => `${statement};`).join("\n\n")}\n`;
  }

  type CliResult = { status: number | null; signal: string | null; stdout: string; stderr: string };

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
      return { status: failure.status ?? null, signal: failure.signal ?? null, stdout: failure.stdout?.toString() ?? "", stderr: failure.stderr?.toString() ?? "" };
    }
  }

  const cliTail = (result: CliResult): string => `${result.stdout}\n${result.stderr}`.trim().slice(-600);

  function errorText(error: unknown): string {
    const record = error as { message?: string; code?: string };
    return `${record?.code ?? ""} ${record?.message ?? ""} ${JSON.stringify(error, Object.getOwnPropertyNames(error ?? {}))}`;
  }

  async function createFromTemplate(admin: any, name: string, template: string): Promise<void> {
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

  async function migrationRows(db: any): Promise<{ total: number; failed: number; finished: number; rolled_back: number }> {
    const [row] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS failed,
              count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished,
              count(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
         FROM _prisma_migrations WHERE migration_name = $1`,
      MIGRATION_NAME,
    )) as Array<{ total: number; failed: number; finished: number; rolled_back: number }>;
    return { total: row!.total, failed: row!.failed, finished: row!.finished, rolled_back: row!.rolled_back };
  }

  async function seedRecord(db: any, tag: string): Promise<{ tenantId: string; recordId: string }> {
    const slug = `m0215a-vocab-${tag}-${randomUUID().slice(0, 8)}`;
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    const [record] = (await db.$queryRawUnsafe(
      `INSERT INTO historical_records
         (tenant_id, source_system, source_table, source_key, record_class, period_state, payload, payload_schema_version)
       VALUES ($1::uuid, 'drill-synthetic', 'vistoriacarro', $2, 'historical', 'historical', '{}'::jsonb, 'vistoriacarro@1')
       RETURNING id`,
      tenant!.id,
      `synthetic-${tag}-${randomUUID().slice(0, 8)}`,
    )) as Array<{ id: string }>;
    return { tenantId: tenant!.id, recordId: record!.id };
  }

  function insertAttachment(
    db: any,
    input: {
      tenantId: string;
      recordId: string;
      column: string;
      kind: string;
      status: string;
      provider?: string | null;
      key?: string | null;
      checksum?: string | null;
      size?: number | null;
    },
  ): Promise<number> {
    return db.$executeRawUnsafe(
      `INSERT INTO historical_attachments
         (tenant_id, historical_record_id, source_system, source_key, piece_role, source_table, source_column, kind, status,
          storage_provider, storage_key, checksum_sha256, size_bytes)
       VALUES ($1::uuid, $2::uuid, 'drill-synthetic', 'k-' || gen_random_uuid()::text,
               CASE WHEN $4 = 'legacy_base64' THEN 'signature'
                    WHEN $4 IN ('photo', 'signature', 'pdf', 'dfe_link', 'message_body', 'webhook_body') THEN $4
                    ELSE 'photo' END,
               'vistoriacarro', $3, $4, $5, $6, $7, $8, $9)`,
      input.tenantId,
      input.recordId,
      input.column,
      input.kind,
      input.status,
      input.provider ?? null,
      input.key ?? null,
      input.checksum ?? null,
      input.size ?? null,
    );
  }

  /** Vermelho esperado: violação de CHECK (23514) nomeando a constraint dada. */
  async function expectCheckViolation(run: Promise<unknown>, constraint: string): Promise<void> {
    let caught: unknown;
    try {
      await run;
    } catch (error) {
      caught = error;
    }
    assert.ok(caught !== undefined, `esperava a violação de ${constraint} e a escrita passou`);
    const text = errorText(caught);
    assert.ok(text.includes("23514"), `esperava o código 23514, veio: ${text.slice(0, 300)}`);
    assert.ok(text.includes(constraint), `esperava o nome ${constraint} no erro, veio: ${text.slice(0, 300)}`);
  }

  async function clientFor(url: string): Promise<any> {
    const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    extraClients.push(client);
    return client;
  }

  test("B-LEG-M02-15a T-B1a: na base migrada os dois CHECK aceitam exatamente HISTORICAL_ATTACHMENT_KINDS (7) e HISTORICAL_ATTACHMENT_STATUSES (5); o resto da tabela é idêntico à base _main", async () => {
    const { db, mainSnapshot } = await drill();
    const migrated = await readConstraintSnapshot(db);

    // Vermelho-controle embutido: na base _main (sem a migração) os conjuntos têm 6 e 4 valores — a
    // comparação com as constantes novas falharia. É exatamente o que a main de hoje mostra (E4.1).
    assert.deepEqual(mainSnapshot.kindValues, ["dfe_link", "message_body", "pdf", "photo", "signature", "webhook_body"]);
    assert.deepEqual(mainSnapshot.statusValues, ["missing", "quarantine", "scan_failed", "stored"]);
    assert.notDeepEqual(mainSnapshot.kindValues, [...HISTORICAL_ATTACHMENT_KINDS].sort(), "sem a migração o kind não bate com o código");
    assert.notDeepEqual(mainSnapshot.statusValues, [...HISTORICAL_ATTACHMENT_STATUSES].sort(), "sem a migração o status não bate com o código");

    // Estado migrado = o vocabulário do código, um só.
    assert.deepEqual(migrated.kindValues, [...HISTORICAL_ATTACHMENT_KINDS].sort(), "kind_chk = HISTORICAL_ATTACHMENT_KINDS");
    assert.deepEqual(migrated.statusValues, [...HISTORICAL_ATTACHMENT_STATUSES].sort(), "status_chk = HISTORICAL_ATTACHMENT_STATUSES");
    assert.equal(migrated.kindValues.length, 7, "7 kinds");
    assert.equal(migrated.statusValues.length, 5, "5 statuses");
    assert.deepEqual(migrated.convalidated, { [KIND_CHK]: true, [STATUS_CHK]: true }, "os dois CHECK reconstruídos estão validados");

    // Toda OUTRA constraint da tabela tem o mesmo nome e o mesmo texto de antes.
    const others = (snapshot: ConstraintSnapshot) =>
      snapshot.all.filter((row) => row.name !== KIND_CHK && row.name !== STATUS_CHK).map((row) => `${row.name}|${row.def}`);
    assert.deepEqual(others(migrated), others(mainSnapshot), "nenhuma outra constraint mudou");
    assert.equal(migrated.all.length, mainSnapshot.all.length, "o número total de constraints é o mesmo");
  });

  test("B-LEG-M02-15a T-B1b: na base migrada a linha pendente e todo valor antigo são aceitos; fora da lista e stored sem chave são recusados pelo nome", async () => {
    const { db } = await drill();
    const { tenantId, recordId } = await seedRecord(db, "b1b");

    // Aceita: a linha pendente que o projetor da 15a grava (E4.2), sem chave de armazenamento e sem hash.
    await insertAttachment(db, { tenantId, recordId, column: "vi_assinatura", kind: "legacy_base64", status: "pending_ingestion" });

    // Aceita: cada um dos 6 tipos antigos com missing, mais quarantine, scan_failed e stored completa.
    let column = 0;
    for (const kind of ["photo", "signature", "pdf", "dfe_link", "message_body", "webhook_body"]) {
      column += 1;
      await insertAttachment(db, { tenantId, recordId, column: `col_${column}`, kind, status: "missing" });
    }
    column += 1;
    await insertAttachment(db, { tenantId, recordId, column: `col_${column}`, kind: "photo", status: "quarantine" });
    column += 1;
    await insertAttachment(db, { tenantId, recordId, column: `col_${column}`, kind: "pdf", status: "scan_failed" });
    column += 1;
    await insertAttachment(db, {
      tenantId,
      recordId,
      column: `col_${column}`,
      kind: "photo",
      status: "stored",
      provider: "local",
      key: `${tenantId}/drill/synthetic.bin`,
      checksum: "ab".repeat(32),
      size: 12,
    });

    const [counted] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM historical_attachments WHERE tenant_id = $1::uuid`,
      tenantId,
    )) as Array<{ n: number }>;
    assert.equal(counted!.n, 10, "1 linha pendente + 9 linhas antigas aceitas");

    // Recusa, com o nome da constraint no erro.
    await expectCheckViolation(
      insertAttachment(db, { tenantId, recordId, column: "bad_kind", kind: "x", status: "missing" }),
      KIND_CHK,
    );
    await expectCheckViolation(
      insertAttachment(db, { tenantId, recordId, column: "bad_status", kind: "photo", status: "pending" }),
      STATUS_CHK,
    );
    await expectCheckViolation(
      insertAttachment(db, { tenantId, recordId, column: "bad_stored", kind: "photo", status: "stored", provider: "local" }),
      "historical_attachments_stored_chk",
    );
  });

  test("B-LEG-M02-15a T-B1c: na base _main a linha pendente é recusada (23514); o migrate deploy real aceita a linha e não muda nenhuma das 9 linhas antigas, coluna a coluna", async () => {
    const { admin, name, mainName } = await drill();
    const copyName = `${name}_c`;
    await createFromTemplate(admin, copyName, mainName);
    const url = databaseUrlFor(copyName);
    const db = await clientFor(url);
    try {
      const { tenantId, recordId } = await seedRecord(db, "b1c");

      // (1) Vermelho-controle executado dentro do teste: ANTES da migração o banco recusa a linha pendente.
      await expectCheckViolation(
        insertAttachment(db, { tenantId, recordId, column: "vi_assinatura", kind: "legacy_base64", status: "pending_ingestion" }),
        KIND_CHK,
      );

      // (2) 9 linhas antigas: os 6 tipos com missing, quarantine, scan_failed e uma stored completa.
      let column = 0;
      for (const kind of ["photo", "signature", "pdf", "dfe_link", "message_body", "webhook_body"]) {
        column += 1;
        await insertAttachment(db, { tenantId, recordId, column: `col_${column}`, kind, status: "missing" });
      }
      column += 1;
      await insertAttachment(db, { tenantId, recordId, column: `col_${column}`, kind: "photo", status: "quarantine" });
      column += 1;
      await insertAttachment(db, { tenantId, recordId, column: `col_${column}`, kind: "pdf", status: "scan_failed" });
      column += 1;
      await insertAttachment(db, {
        tenantId,
        recordId,
        column: `col_${column}`,
        kind: "photo",
        status: "stored",
        provider: "local",
        key: `${tenantId}/drill/synthetic.bin`,
        checksum: "ab".repeat(32),
        size: 12,
      });
      const readRows = () =>
        db.$queryRawUnsafe(
          `SELECT * FROM historical_attachments WHERE tenant_id = $1::uuid ORDER BY source_column, kind`,
          tenantId,
        );
      const before = await readRows();
      assert.equal(before.length, 9, "9 linhas antigas gravadas antes do deploy");

      // (3) O migrate deploy REAL (CLI do repositório, todas as migrações) sobre a cópia.
      const startedAt = Date.now();
      const deploy = runPrisma(["migrate", "deploy"], null, ROOT, url);
      assert.equal(deploy.status, 0, `migrate deploy real na cópia _c: ${cliTail(deploy)}`);
      console.log(`[vocab-drill T-B1c] migrate deploy incremental em ${Date.now() - startedAt} ms`);
      const [applied] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
        MIGRATION_NAME,
      )) as Array<{ n: number }>;
      assert.equal(applied!.n, 1, "a migração do bloco foi aplicada na cópia");

      // (4) As 9 linhas atravessam a migração sem mudar em coluna nenhuma, inclusive updated_at.
      const after = await readRows();
      assert.deepEqual(after, before, "nenhuma linha antiga mudou em nenhuma coluna (inclusive updated_at)");

      // (5) A linha pendente agora entra.
      await insertAttachment(db, { tenantId, recordId, column: "vi_assinatura", kind: "legacy_base64", status: "pending_ingestion" });
      const [pending] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM historical_attachments
          WHERE tenant_id = $1::uuid AND kind = 'legacy_base64' AND status = 'pending_ingestion'`,
        tenantId,
      )) as Array<{ n: number }>;
      assert.equal(pending!.n, 1, "a linha pendente é aceita depois da migração");
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
      extraDatabases.delete(copyName);
    }
  });

  test("B-LEG-M02-15a T-B1p: para k = 1..4 o deploy com falha injetada depois da k-ésima sentença é atômico; resolve --rolled-back + deploy convergem para o T-B1a", async () => {
    const { admin, name, mainName, mainSnapshot, configPath, tempRoot, migrationsDir } = await drill();
    assert.equal(rawStatements().length, 6, "o leitor de sentenças acha 6 (BEGIN, 4 ALTER, COMMIT)");
    assert.equal(downStatements().length, 4, "o rodapé traz 4 sentenças");

    const migrationFile = path.join(migrationsDir, MIGRATION_NAME, "migration.sql");
    mkdirSync(path.dirname(migrationFile));
    const cleanMigration = readFileSync(path.join(ROOT, MIGRATION));
    const failures: string[] = [];
    for (let k = 1; k <= 4; k += 1) {
      const copyName = `${name}_k${k}`;
      const url = databaseUrlFor(copyName);
      const startedAt = Date.now();
      let db: any;
      try {
        await createFromTemplate(admin, copyName, mainName);
        writeFileSync(migrationFile, variantWithFailureAfter(k));
        const failed = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.ok(
          failed.signal === null && typeof failed.status === "number" && failed.status !== 0,
          `deploy com falha injetada depois da sentença ${k} tinha de sair com ec ≠ 0 (status ${failed.status}, sinal ${failed.signal}): ${cliTail(failed)}`,
        );
        db = await clientFor(url);
        const broken = await readConstraintSnapshot(db);
        assert.equal(broken.kindDef, mainSnapshot.kindDef, `k=${k}: kind_chk continua com o texto da _main`);
        assert.equal(broken.statusDef, mainSnapshot.statusDef, `k=${k}: status_chk continua com o texto da _main`);
        assert.deepEqual(await migrationRows(db), { total: 1, failed: 1, finished: 0, rolled_back: 0 }, `k=${k}: 1 linha falha em _prisma_migrations`);

        writeFileSync(migrationFile, cleanMigration);
        const blocked = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.ok(blocked.signal === null && typeof blocked.status === "number" && blocked.status !== 0, `k=${k}: redeploy sobre a linha falha tinha de sair com ec ≠ 0: ${cliTail(blocked)}`);
        assert.match(blocked.stderr, /P3009/, `k=${k}: redeploy sobre a linha falha: esperado P3009 — ${cliTail(blocked)}`);
        const resolved = runPrisma(["migrate", "resolve", "--rolled-back", MIGRATION_NAME], configPath, tempRoot, url);
        assert.equal(resolved.status, 0, `k=${k}: migrate resolve --rolled-back: ${cliTail(resolved)}`);
        const redeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.equal(redeploy.status, 0, `k=${k}: deploy depois do resolve tinha de convergir: ${cliTail(redeploy)}`);

        const converged = await readConstraintSnapshot(db);
        assert.deepEqual(converged.kindValues, [...HISTORICAL_ATTACHMENT_KINDS].sort(), `k=${k}: converge para o estado do T-B1a (kind)`);
        assert.deepEqual(converged.statusValues, [...HISTORICAL_ATTACHMENT_STATUSES].sort(), `k=${k}: converge para o estado do T-B1a (status)`);
        assert.deepEqual(await migrationRows(db), { total: 2, failed: 0, finished: 1, rolled_back: 1 }, `k=${k}: 1 aplicada e 1 revertida`);
        console.log(`[vocab-drill T-B1p] k=${k}: atômico e convergente em ${Date.now() - startedAt} ms`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`k=${k}: ${message.slice(0, 700)}`);
        console.log(`[vocab-drill T-B1p] k=${k}: FALHOU em ${Date.now() - startedAt} ms — ${message.split("\n")[0]}`);
      } finally {
        await db?.$disconnect();
        await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
        extraDatabases.delete(copyName);
      }
    }
    writeFileSync(migrationFile, cleanMigration);
    assert.deepEqual(failures, [], `T-B1p: prefixos em que a migração não foi atômica ou a recuperação não convergiu:\n${failures.join("\n")}`);
  });

  test("B-LEG-M02-15a T-B1d: a volta manual do rodapé funciona com zero linha nova e falha (23514) sem mudar nada quando há linha pendente", async () => {
    const { admin, name, mainName, mainSnapshot } = await drill();
    const copyName = `${name}_d`;
    await createFromTemplate(admin, copyName, mainName);
    const db = await clientFor(databaseUrlFor(copyName));
    try {
      // Prepara o estado migrado aplicando as 4 sentenças do corpo numa transação.
      await db.$transaction(upStatements().map((statement) => db.$executeRawUnsafe(statement)));
      const migrated = await readConstraintSnapshot(db);
      assert.deepEqual(migrated.kindValues, [...HISTORICAL_ATTACHMENT_KINDS].sort(), "up aplicado: kind novo");
      assert.deepEqual(migrated.statusValues, [...HISTORICAL_ATTACHMENT_STATUSES].sort(), "up aplicado: status novo");

      // (i) Tabela sem linha nova: a volta aplica, os dois CHECK voltam ao texto da _main e o re-up converge.
      await db.$transaction(downStatements().map((statement) => db.$executeRawUnsafe(statement)));
      const reverted = await readConstraintSnapshot(db);
      assert.equal(reverted.kindDef, mainSnapshot.kindDef, "down: kind_chk voltou ao texto da _main");
      assert.equal(reverted.statusDef, mainSnapshot.statusDef, "down: status_chk voltou ao texto da _main");
      await db.$transaction(upStatements().map((statement) => db.$executeRawUnsafe(statement)));
      const reapplied = await readConstraintSnapshot(db);
      assert.deepEqual(reapplied.kindValues, [...HISTORICAL_ATTACHMENT_KINDS].sort(), "re-up converge (kind)");
      assert.deepEqual(reapplied.statusValues, [...HISTORICAL_ATTACHMENT_STATUSES].sort(), "re-up converge (status)");

      // (ii) Com 1 linha pendente: a volta falha (23514), a transação recua, a linha continua e os CHECK continuam novos.
      const { tenantId, recordId } = await seedRecord(db, "b1d");
      await insertAttachment(db, { tenantId, recordId, column: "vi_assinatura", kind: "legacy_base64", status: "pending_ingestion" });
      await expectCheckViolation(
        db.$transaction(downStatements().map((statement) => db.$executeRawUnsafe(statement))),
        KIND_CHK,
      );
      const [pending] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM historical_attachments
          WHERE tenant_id = $1::uuid AND kind = 'legacy_base64' AND status = 'pending_ingestion'`,
        tenantId,
      )) as Array<{ n: number }>;
      assert.equal(pending!.n, 1, "a transação recuou: a linha pendente continua lá");
      const afterFailedDown = await readConstraintSnapshot(db);
      assert.deepEqual(afterFailedDown.kindValues, [...HISTORICAL_ATTACHMENT_KINDS].sort(), "os CHECK continuam os novos (kind)");
      assert.deepEqual(afterFailedDown.statusValues, [...HISTORICAL_ATTACHMENT_STATUSES].sort(), "os CHECK continuam os novos (status)");
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
      extraDatabases.delete(copyName);
    }
  });
}
