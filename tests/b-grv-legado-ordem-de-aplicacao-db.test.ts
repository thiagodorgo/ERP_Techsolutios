// B-GRV-LEGADO-IDEMPOTENCIA — T-09 / CA-09: a ordem de ENTRADA (git) e a ordem LEXICAL de aplicação
// das migrações convergem para o MESMO schema e o MESMO catálogo de permissões.
//
// COMO PROVA EM BASE PRÓPRIA
// Aplica TODAS as migrações duas vezes, cada uma em um banco limpo criado de `template0`:
//   - base L: ordem lexical (o que o `migrate deploy` faz em produção), com os diretórios renomeados
//     para `NNNN_<original>` — o prefixo força a ordem desejada sem tocar no nome real dentro da
//     migração;
//   - base O: ordem de entrada (git log --diff-filter=A, do mais antigo para o mais novo), mesma
//     técnica de renome.
// Depois compara, entre L e O: o conjunto de `_prisma_migrations` (todo mundo aplicado UMA vez), o
// schema normalizado (colunas, constraints, índices, RLS, políticas, sequences, tipos enum/domínio,
// funções e triggers) e o catálogo de permissões (permissions + role_permissions).
//
// PROVA DE SENSIBILIDADE (M-09): uma migração SINTÉTICA (`grv_idempotencia_synthetic_fiscal_documents_
// delete`) que faz `DELETE FROM permissions WHERE key = 'screen:finance.fiscalDocuments'` é injetada
// DEPOIS do grant (`20261205150000_grant_fiscal_documents_screen`) nas DUAS ordens. Nenhuma migração
// posterior re-grata ou referencia essa permissão, então o efeito do DELETE é permanente e observável.
// A âncora `SYNTHETIC_AFTER_GRANT_IN_L` controla a posição na ordem L: trocá-la de "after" para
// "before" põe o DELETE ANTES do grant SÓ em L (em O continua depois) — o catálogo diverge e T-09
// morre. Literal único para a troca de mutação: `SYNTHETIC_AFTER_GRANT_IN_L = "after"`.

import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { buildApplyOrder } from "../scripts/migration-apply-order.mjs";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATIONS_DIR = path.join(ROOT, "prisma", "migrations");

const GRANT_MIGRATION = "20261205150000_grant_fiscal_documents_screen";
const SYNTHETIC_NAME = "grv_idempotencia_synthetic_fiscal_documents_delete";
const FISCAL_KEY = "screen:finance.fiscalDocuments";

// B-MF-1: a ordem de entrada nasce do PISO congelado (tests/fixtures/migration-entry-order-frozen.json). O sha256 do
// piso é cravado aqui (M1 tira um nome do piso e quebra nesta asserção); a ordem histórica é ancorada em M2.
const PISO_SHA = "6e5c5935b311275856fb421d5c92f34b088ead01e5bacd78db674560bd28b905";
// M2 (âncora): na ordem de ENTRADA cronológica, `20261218150000_add_legacy_media_upload_progress` entrou ANTES de
// `20261218120000_legacy_custody_signed_events` (o carimbo 12:00 não é a hora de entrada). TROCA DE MUTAÇÃO:
// `inputOrder` só lexical (sem piso) põe o 12:00 na frente do 15:00 e quebra o teste "o piso preserva a ordem histórica".
const ENTRADA_ANTES = "20261218150000_add_legacy_media_upload_progress";
const ENTRADA_DEPOIS = "20261218120000_legacy_custody_signed_events";

// M-09 (âncora): na ordem L a entrada sintética fica DEPOIS do grant, igual à ordem O.
// TROCA DE MUTAÇÃO: "after" -> "before".
const SYNTHETIC_AFTER_GRANT_IN_L: "after" | "before" = "after";

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

const syntheticMigrationSql = (): string =>
  `BEGIN;\nDELETE FROM permissions WHERE key = '${FISCAL_KEY}';\nCOMMIT;\n`;

// ── estrutura ────────────────────────────────────────────────────────────────────────────────────────

test("B-GRV-IDEMP T-09 estrutura: piso congelado cobre todas as migrações", () => {
  const order = buildApplyOrder();
  const onDisk = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  assert.equal(order.schemaVersion, 2, "piso no schemaVersion 2 (B-MF-1)");
  assert.deepEqual(order.lexical, onDisk, "lexical == diretórios no disco em ordem");
  assert.deepEqual([...order.inputOrder].sort(), [...order.lexical].sort(), "inputOrder e lexical têm o mesmo conjunto");
  assert.equal(new Set(order.lexical).size, order.lexical.length, "lexical sem duplicatas");
  assert.equal(new Set(order.inputOrder).size, order.inputOrder.length, "inputOrder sem duplicatas");
  assert.equal(new Set(order.piso).size, order.piso.length, "piso sem duplicatas");
  for (const name of order.piso) assert.ok(onDisk.includes(name), `nome do piso existe no disco: ${name}`);
  assert.equal(
    createHash("sha256").update(JSON.stringify(order.piso)).digest("hex"),
    PISO_SHA,
    "sha256 do piso igual ao literal do teste (M1 tira um nome do piso e quebra aqui)",
  );
});

test("B-GRV-IDEMP T-09 estrutura: a ordem de entrada preserva a ordem histórica do piso", () => {
  const order = buildApplyOrder();
  const antes = order.inputOrder.indexOf(ENTRADA_ANTES);
  const depois = order.inputOrder.indexOf(ENTRADA_DEPOIS);
  assert.ok(antes !== -1, `${ENTRADA_ANTES} presente na ordem de entrada`);
  assert.ok(depois !== -1, `${ENTRADA_DEPOIS} presente na ordem de entrada`);
  assert.ok(antes < depois, `${ENTRADA_ANTES} entrou antes de ${ENTRADA_DEPOIS} (M2: inputOrder só lexical rompe aqui)`);
});

// ── prova em base ─────────────────────────────────────────────────────────────────────────────────────

if (!connectionString) {
  test("B-GRV-IDEMP T-09: ordem de entrada e lexical dão resultado igual exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  const extraDatabases = new Set<string>();
  const tempDirs = new Set<string>();
  let adminForTeardown: PrismaClient | undefined;

  const baseName = ((): string => {
    const source = new URL(connectionString!);
    return decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
  })();

  type CliResult = { status: number | null; stdout: string; stderr: string };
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

  after(async () => {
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

  function insertSynthetic(order: readonly string[], afterGrant: boolean): string[] {
    const idx = order.indexOf(GRANT_MIGRATION);
    assert.notEqual(idx, -1, "a migração do grant está na ordem");
    const out = [...order];
    out.splice(afterGrant ? idx + 1 : idx, 0, SYNTHETIC_NAME);
    return out;
  }

  function buildPrefixedMigrationsDir(tempRoot: string, order: readonly string[]): string {
    const migrationsDir = path.join(tempRoot, "migrations");
    mkdirSync(migrationsDir);
    for (const [index, name] of order.entries()) {
      const dest = path.join(migrationsDir, `${String(index).padStart(4, "0")}_${name}`);
      if (name === SYNTHETIC_NAME) {
        mkdirSync(dest, { recursive: true });
        writeFileSync(path.join(dest, "migration.sql"), syntheticMigrationSql());
      } else {
        cpSync(path.join(MIGRATIONS_DIR, name), dest, { recursive: true });
      }
    }
    return migrationsDir;
  }

  function writePrismaConfig(tempRoot: string, migrationsDir: string): string {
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
    return configPath;
  }

  async function deployOrder(admin: PrismaClient, label: string, order: readonly string[]): Promise<PrismaClient> {
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "grvorder-"));
    tempDirs.add(tempRoot);
    const migrationsDir = buildPrefixedMigrationsDir(tempRoot, order);
    const configPath = writePrismaConfig(tempRoot, migrationsDir);
    const dbName = `${baseName}_grvorder_${label}_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(dbName, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${dbName}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
    extraDatabases.add(dbName);
    const result = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(dbName));
    assert.equal(result.status, 0, `deploy da ordem ${label}: ${cliTail(result)}`);
    return createPrismaClient(databaseUrlFor(dbName));
  }

  async function appliedNames(db: PrismaClient): Promise<string[]> {
    const rows = await db.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT migration_name::text AS name FROM _prisma_migrations ORDER BY migration_name`,
    );
    // Comparação por CONJUNTO: `ORDER BY migration_name` segue a ordem NNNN_ (ordem de aplicação),
    // que difere da ordem ASCII quando a entrada sintética (`grv_...`) fica entre `grant_...` e
    // `20261205..._m04`; a ordenação canônica em JS alinha com `expectedNames` e prova só que cada
    // migração foi aplicada exatamente uma vez (M-09 quebra no catálogo, nunca aqui).
    return rows.map((row) => row.name.replace(/^\d{4}_/, "")).sort();
  }

  // O "catálogo de permissões" são as CHAVES + a matriz de concessão (role→permission): o que define o
  // controle de acesso. O `description` é texto de rótulo, e o main já tem uma migração M11 ("catálogo
  // fixo") que reescreve `description` de forma ORDEM-DEPENDENTE (vs. as migrações que gravam descrições
  // específicas). Comparar `description` faria L != O por um artefato cosmético pré-existente, alheio à
  // semântica de acesso — por isso a linha PERM carrega só a chave. M-09 (DELETE da permissão fiscal)
  // continua divergindo aqui: some a chave E as concessões em O, mas em L o grant a reinsere.
  const hasFiscalPerm = (lines: string[]): boolean => lines.some((line) => line === `PERM|${FISCAL_KEY}`);

  async function catalogSignature(db: PrismaClient): Promise<string[]> {
    const lines: string[] = [];
    const perms = await db.$queryRawUnsafe<Array<{ key: string }>>(
      `SELECT key::text AS key FROM permissions ORDER BY key`,
    );
    for (const row of perms) lines.push(`PERM|${row.key}`);

    const grants = await db.$queryRawUnsafe<Array<{ rk: string; pk: string }>>(
      `SELECT r.key::text AS rk, p.key::text AS pk
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        ORDER BY rk, pk`,
    );
    for (const row of grants) lines.push(`GRANT|${row.rk}|${row.pk}`);
    return lines.map(normalize);
  }

  /** Assinatura normalizada e ORDEM-INDEPENDENTE do schema: objetos de migração em linhas ordenadas. */
  async function schemaSignature(db: PrismaClient): Promise<string[]> {
    const filter = `n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'`;
    const lines: string[] = [];

    // Assinatura por NOME (não por `attnum`): `ALTER TABLE ... ADD COLUMN` anexa na ordem física de
    // aplicação, então a posição é um artefato da ordem e NÃO é propriedade do schema lógico. O nome
    // da coluna é o que converge; a posição fica de fora para a comparação L == O ser ordem-independente.
    const rels = await db.$queryRawUnsafe<Array<{ s: string; t: string; name: string; ty: string; nn: boolean; def: string }>>(
      `SELECT n.nspname::text AS s, c.relname::text AS t, a.attname::text AS name, format_type(a.atttypid, a.atttypmod)::text AS ty,
              a.attnotnull AS nn, COALESCE(pg_get_expr(d.adbin, d.adrelid)::text, '') AS def
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
        WHERE c.relkind IN ('r','p') AND ${filter} AND c.relname <> '_prisma_migrations'
        ORDER BY s, t, name`,
    );
    for (const row of rels) lines.push(`COL|${row.s}.${row.t}|${row.name}|${row.ty}|${row.nn ? "NOT NULL" : "NULL"}|${row.def}`);

    const cons = await db.$queryRawUnsafe<Array<{ s: string; t: string; name: string; type: string; def: string }>>(
      `SELECT n.nspname::text AS s, c.relname::text AS t, con.conname::text AS name, con.contype::text AS type,
              pg_get_constraintdef(con.oid)::text AS def
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p') AND ${filter}
        ORDER BY s, t, name`,
    );
    for (const row of cons) lines.push(`CON|${row.s}.${row.t}|${row.name}|${row.type}|${row.def}`);

    const idxs = await db.$queryRawUnsafe<Array<{ s: string; t: string; name: string; def: string }>>(
      `SELECT n.nspname::text AS s, c.relname::text AS t, ic.relname::text AS name, pg_get_indexdef(i.indexrelid)::text AS def
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_class ic ON ic.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p') AND ${filter}
        ORDER BY s, t, name`,
    );
    for (const row of idxs) lines.push(`IDX|${row.s}.${row.t}|${row.name}|${row.def}`);

    const rls = await db.$queryRawUnsafe<Array<{ s: string; t: string; r: boolean; f: boolean }>>(
      `SELECT n.nspname::text AS s, c.relname::text AS t, c.relrowsecurity AS r, c.relforcerowsecurity AS f
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p') AND ${filter}
        ORDER BY s, t`,
    );
    for (const row of rls) lines.push(`RLS|${row.s}.${row.t}|${row.r ? "on" : "off"}|${row.f ? "on" : "off"}`);

    const pols = await db.$queryRawUnsafe<Array<{ s: string; t: string; name: string; cmd: string; perm: boolean; qual: string; wc: string }>>(
      `SELECT n.nspname::text AS s, c.relname::text AS t, p.polname::text AS name, p.polcmd::text AS cmd, p.polpermissive AS perm,
              COALESCE(pg_get_expr(p.polqual, p.polrelid)::text, '') AS qual, COALESCE(pg_get_expr(p.polwithcheck, p.polrelid)::text, '') AS wc
         FROM pg_policy p
         JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p') AND ${filter}
        ORDER BY s, t, name`,
    );
    for (const row of pols) lines.push(`POL|${row.s}.${row.t}|${row.name}|${row.cmd}|${row.perm ? "permissive" : "restrictive"}|${row.qual}|${row.wc}`);

    const seqs = await db.$queryRawUnsafe<Array<{ s: string; name: string; ty: string; st: number; inc: number; mx: number; mn: number; ca: number; cy: boolean }>>(
      `SELECT n.nspname::text AS s, c.relname::text AS name, format_type(seq.seqtypid, NULL)::text AS ty,
              seq.seqstart AS st, seq.seqincrement AS inc, seq.seqmax AS mx, seq.seqmin AS mn, seq.seqcache AS ca, seq.seqcycle AS cy
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_sequence seq ON seq.seqrelid = c.oid
        WHERE c.relkind = 'S' AND ${filter}
        ORDER BY s, name`,
    );
    for (const row of seqs) lines.push(`SEQ|${row.s}.${row.name}|${row.ty}|${row.st}|${row.inc}|${row.mx}|${row.mn}|${row.ca}|${row.cy ? "cycle" : "nocycle"}`);

    const types = await db.$queryRawUnsafe<Array<{ s: string; name: string; ty: string; labels: string; base: string; def: string }>>(
      `SELECT n.nspname::text AS s, t.typname::text AS name, t.typtype::text AS ty,
              COALESCE((SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumlabel) FROM pg_enum e WHERE e.enumtypid = t.oid), '') AS labels,
              COALESCE(t.typbasetype::regtype::text, '') AS base, COALESCE(pg_get_expr(t.typdefaultbin, 0)::text, '') AS def
         FROM pg_type t
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE t.typtype IN ('e','d') AND ${filter}
        ORDER BY s, name`,
    );
    for (const row of types) lines.push(`TYP|${row.s}.${row.name}|${row.ty}|${row.labels}|${row.base}|${row.def}`);

    const funcs = await db.$queryRawUnsafe<Array<{ s: string; name: string; args: string; res: string; kind: string; def: string }>>(
      `SELECT n.nspname::text AS s, p.proname::text AS name, pg_get_function_identity_arguments(p.oid)::text AS args,
              COALESCE(pg_get_function_result(p.oid)::text, '') AS res, p.prokind::text AS kind, pg_get_functiondef(p.oid)::text AS def
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE ${filter}
        ORDER BY s, name, args`,
    );
    for (const row of funcs) lines.push(`FN|${row.s}.${row.name}|${row.args}|${row.res}|${row.kind}|${row.def}`);

    const trgs = await db.$queryRawUnsafe<Array<{ s: string; t: string; name: string; enabled: string; def: string }>>(
      `SELECT n.nspname::text AS s, c.relname::text AS t, tg.tgname::text AS name, tg.tgenabled::text AS enabled,
              pg_get_triggerdef(tg.oid)::text AS def
         FROM pg_trigger tg
         JOIN pg_class c ON c.oid = tg.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE NOT tg.tgisinternal AND c.relkind IN ('r','p') AND ${filter}
        ORDER BY s, t, name`,
    );
    for (const row of trgs) lines.push(`TRG|${row.s}.${row.t}|${row.name}|${row.enabled}|${row.def}`);

    return lines.map(normalize);
  }

  test("B-GRV-IDEMP T-09: ordem de entrada e lexical dão resultado igual", async () => {
    const admin = createPrismaClient(connectionString!);
    adminForTeardown = admin;
    const order = buildApplyOrder();

    const orderL = insertSynthetic(order.lexical, SYNTHETIC_AFTER_GRANT_IN_L === "after");
    const orderO = insertSynthetic(order.inputOrder, true);

    const dbL = await deployOrder(admin, "lex", orderL);
    const dbO = await deployOrder(admin, "ent", orderO);
    try {
      const expectedNames = [...order.lexical, SYNTHETIC_NAME].sort();
      assert.deepEqual(await appliedNames(dbL), expectedNames, "L aplicou cada migração exatamente uma vez");
      assert.deepEqual(await appliedNames(dbO), expectedNames, "O aplicou cada migração exatamente uma vez");

      const schemaL = await schemaSignature(dbL);
      const schemaO = await schemaSignature(dbO);
      assert.deepEqual(schemaL, schemaO, "schema convergido: L == O");

      const catalogL = await catalogSignature(dbL);
      const catalogO = await catalogSignature(dbO);
      assert.deepEqual(catalogL, catalogO, "catálogo de permissões convergido: L == O (M-09 troca 'after' por 'before' e quebra aqui)");

      // Sanidade da prova: a entrada sintética rodou DEPOIS do grant e apagou a permissão fiscal em AMBAS.
      assert.equal(hasFiscalPerm(catalogL), false, "L: DELETE sintético removeu a permissão fiscal (rodou depois do grant)");
      assert.equal(hasFiscalPerm(catalogO), false, "O: DELETE sintético removeu a permissão fiscal (rodou depois do grant)");
    } finally {
      await dbL.$disconnect();
      await dbO.$disconnect();
    }
  });
}