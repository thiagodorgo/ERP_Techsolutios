import "dotenv/config";

import { splitStatements as splitMigrationStatements } from "../scripts/migration-transaction-guard.mjs";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M03-04a · T-08 e T-09 — drill da migração do ATO de quitação manual em BASE PRÓPRIA.
// Molde: tests/leg-m04-02b-launches-migration-drill-db.test.ts (deriva `<base>_drill_<aleatório>` com
// TEMPLATE template0, roda `prisma migrate deploy` REAL num processo filho, aplica o corpo e o runbook
// `-- ROLLBACK` do rodapé do próprio arquivo e derruba a base no teardown).
// O que se prova — objeto de banco conferido pelo NOME e pelo TEXTO INTEIRO normalizado, nunca `some(regex)`:
//   T-08 índice único da ação `(tenant_id, actor_user_id, client_action_id)` e o predicado PARCIAL do índice
//        de idempotência de `financial_entries`, este com efeito provado por DML ADVERSARIAL (não só string);
//        `pg_class.relrowsecurity = true` E `relforcerowsecurity = true` em CADA tabela nova; política por
//        texto inteiro; cruzamento de 2 organizações sob papel NOSUPERUSER sem BYPASSRLS.
//   T-09 `migrate deploy` real, BEGIN/COMMIT explícitos, migração ADITIVA (nenhum DROP/DELETE/TRUNCATE
//        executável), replay do corpo convergente, descida do runbook que devolve o estado anterior e todo
//        prefixo quebrado atômico (nenhuma sentença fica aplicada pela metade).
// Nenhuma linha é apagada por variável: a limpeza entre casos desliga o gatilho só-inserção pelo nome
// literal da tabela, na base DESCARTÁVEL do drill, e o religa em seguida.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261207120000_m03_04_manual_settlement";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const SETTLEMENTS = "impound_manual_settlements";
const LINES = "impound_manual_settlement_lines";
const ACTION_KEY = "impound_manual_settlements_actor_action_key";
const ENTRY_KEY = "impound_manual_settlements_entry_key";
const LINE_CHARGE_KEY = "impound_manual_settlement_lines_charge_key";
// Índice PARCIAL pré-existente (migration 20260812000000) do qual o ato REUSA a idempotência do
// recebimento: o plano (M-03) cobra que o drill prenda o predicado inteiro, não só o nome.
const ENTRIES_ACTIVE_KEY = "financial_entries_title_client_action_active_key";

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * Divide o SQL em sentenças respeitando strings dollar-quoted (`$fn$ … $fn$`) e aspas simples. O divisor
 * ingênuo `split(/;\s*\n/)` corta o corpo plpgsql do gatilho só-inserção no meio (o `;` de `RAISE
 * EXCEPTION …;` e o de `END;`) e o drill reaplicaria fragmentos — `42601 unterminated dollar-quoted
 * string`. A migração segue o molde do repositório; quem se adapta é o leitor.
 */
function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: string | undefined;
  let index = 0;
  while (index < sql.length) {
    const char = sql[index]!;
    if (quote === undefined) {
      if (char === "'") {
        quote = "'";
        current += char;
        index += 1;
        continue;
      }
      const dollar = DOLLAR_TAG.exec(sql.slice(index));
      if (dollar) {
        quote = dollar[0];
        current += dollar[0];
        index += dollar[0].length;
        continue;
      }
      if (char === ";") {
        statements.push(current);
        current = "";
        index += 1;
        continue;
      }
      current += char;
      index += 1;
      continue;
    }
    if (quote === "'") {
      if (char === "'" && sql[index + 1] === "'") {
        current += "''";
        index += 2;
        continue;
      }
      if (char === "'") quote = undefined;
      current += char;
      index += 1;
      continue;
    }
    if (sql.startsWith(quote, index)) {
      current += quote;
      index += quote.length;
      quote = undefined;
      continue;
    }
    current += char;
    index += 1;
  }
  if (current.trim()) statements.push(current);
  return statements.map((statement) => statement.trim()).filter(Boolean);
}
function bodyStatements(): string[] {
  const executable = migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  return splitStatements(executable).filter((statement) => !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** O runbook de descida mora no rodapé `-- ROLLBACK`, uma sentença por linha comentada. */
function rollbackStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));
  assert.ok(start >= 0, "a migração traz o runbook `-- ROLLBACK`");
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--")) break;
    if (/^--\s*(DROP|ALTER)/.test(line)) body.push(line.replace(/^--\s?/, "").replace(/;\s*$/, "").trim());
  }
  return body.filter(Boolean);
}

test("T-08/T-09 (estático): a migração é atômica, ADITIVA e traz RLS ENABLE+FORCE, os únicos nomeados e o gatilho só-inserção nas duas tabelas", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  for (const table of [SETTLEMENTS, LINES]) {
    assert.ok(sql.includes(`CREATE TABLE "${table}"`), `a tabela ${table} é criada`);
    assert.ok(sql.includes(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`), `RLS ligado em ${table}`);
    assert.ok(sql.includes(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`), `RLS FORÇADO em ${table} (vale também para o dono)`);
    assert.ok(sql.includes(`CREATE POLICY "${table}_tenant_isolation" ON "${table}"`), `política nomeada em ${table}`);
    assert.ok(sql.includes(`BEFORE UPDATE OR DELETE ON "${table}"`), `gatilho só-inserção em ${table}`);
  }
  assert.ok(sql.includes(`CREATE UNIQUE INDEX "${ACTION_KEY}"`), "o único da ação é nomeado");
  assert.ok(sql.includes(`CREATE UNIQUE INDEX "${ENTRY_KEY}"`), "o único do recebimento é nomeado");
  assert.ok(sql.includes(`CREATE UNIQUE INDEX "${LINE_CHARGE_KEY}"`), "o único de uma baixa por linha é nomeado");

  // ADITIVA: nenhuma sentença EXECUTÁVEL derruba ou reescreve objeto/dado anterior ao bloco. Não se procura
  // a palavra solta no texto — `ON UPDATE CASCADE` e o `BEFORE UPDATE OR DELETE` do gatilho são estrutura
  // ADITIVA; o que vale é a forma de cada sentença.
  const statements = bodyStatements();
  assert.ok(statements.length >= 20, "a migração tem uma sequência material de DDL");
  const ADDITIVE =
    /^(BEGIN|COMMIT|CREATE TABLE|CREATE UNIQUE INDEX|CREATE INDEX|CREATE OR REPLACE FUNCTION|CREATE TRIGGER|CREATE POLICY|ALTER TABLE "[a-z_]+" ADD (CONSTRAINT|COLUMN)|ALTER TABLE "[a-z_]+" (ENABLE|FORCE) ROW LEVEL SECURITY)\b/i;
  for (const statement of statements) {
    assert.match(statement, ADDITIVE, `sentença fora das formas aditivas: ${statement.slice(0, 70)}`);
    assert.ok(!/\b(DROP|TRUNCATE)\b/i.test(statement), `sentença executável com DROP/TRUNCATE: ${statement.slice(0, 70)}`);
    assert.ok(!/\bDELETE\s+FROM\b/i.test(statement), `sentença executável com DELETE: ${statement.slice(0, 70)}`);
  }
  assert.ok(rollbackStatements().length >= 5, "o runbook de descida está escrito (2 gatilhos, 1 função, 2 tabelas)");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-08/T-09 (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: PrismaClient | undefined;
  let db: PrismaClient | undefined;
  let targetUrl: string;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  const run = (sql: string, ...params: unknown[]): Promise<unknown> => {
    assert.ok(db, "o drill depende do caso (a)");
    return db!.$queryRawUnsafe(sql, ...params);
  };

  async function scalar(sql: string, ...params: unknown[]): Promise<string> {
    const rows = (await run(sql, ...params)) as Array<Record<string, unknown>>;
    const value = rows[0] ? Object.values(rows[0])[0] : undefined;
    assert.ok(value !== undefined && value !== null, "o INSERT do drill tem de devolver o id");
    return String(value);
  }

  type Catalog = {
    settlements: number;
    settlementsRls: number;
    settlementsForced: number;
    lines: number;
    linesRls: number;
    linesForced: number;
    settlementPolicies: number;
    linePolicies: number;
    settlementIndexes: number;
    lineIndexes: number;
    triggers: number;
    blockFunction: number;
  };

  /** O estado observável da fatia: as 2 tabelas, RLS ENABLE e FORCE em cada uma, políticas, índices, gatilhos. */
  async function catalog(): Promise<Catalog> {
    const rows = (await run(
      `SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1) AS settlements,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1 AND c.relrowsecurity) AS "settlementsRls",
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1 AND c.relforcerowsecurity) AS "settlementsForced",
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $2) AS lines,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $2 AND c.relrowsecurity) AS "linesRls",
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $2 AND c.relforcerowsecurity) AS "linesForced",
        (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = $1) AS "settlementPolicies",
        (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = $2) AS "linePolicies",
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1) AS "settlementIndexes",
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND tablename = $2) AS "lineIndexes",
        (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND NOT t.tgisinternal AND c.relname IN ($1, $2)) AS triggers,
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'impound_manual_settlements_block_mutation') AS "blockFunction"`,
      SETTLEMENTS,
      LINES,
    )) as Array<Catalog>;
    return rows[0]!;
  }

  // 5 índices no ato (pkey + (tenant_id,id) + ação + recebimento + (tenant_id,process_id,paid_at)) e 4 na
  // linha (pkey + (tenant_id,id) + uma baixa por linha + (tenant_id,settlement_id)) — medidos no catálogo.
  const FULL: Catalog = {
    settlements: 1,
    settlementsRls: 1,
    settlementsForced: 1,
    lines: 1,
    linesRls: 1,
    linesForced: 1,
    settlementPolicies: 1,
    linePolicies: 1,
    // 5 da migração do bloco + 1 do faturamento mensal (20261230150000_b_leg_m13_04_billing_report_indexes).
    settlementIndexes: 6,
    lineIndexes: 4,
    triggers: 2,
    blockFunction: 1,
  };
  /** O replay só do corpo do bloco não recria o índice do faturamento mensal, que é de migração posterior. */
  const REPLAY = { ...FULL, settlementIndexes: 5 };
  const EMPTY: Catalog = {
    settlements: 0,
    settlementsRls: 0,
    settlementsForced: 0,
    lines: 0,
    linesRls: 0,
    linesForced: 0,
    settlementPolicies: 0,
    linePolicies: 0,
    settlementIndexes: 0,
    lineIndexes: 0,
    triggers: 0,
    blockFunction: 0,
  };
  type Chain = {
    tenantId: string;
    processId: string;
    accountId: string;
    titleId: string;
    entryId: string;
    chargeId: string;
    userId: string;
  };

  /** Cadeia de pais REAL (as FKs compostas tenant-first RESTRICT do ato exigem): tenant → perfil → processo
   *  → conta → título → recebimento → encargo. Sem ela não há como gravar um ato nem provar RLS com linha
   *  dentro. Molde dos INSERTs: tests/b-leg-m03-04a-settlement-db.test.ts (mesma base, mesmos NOT NULL). */
  async function seedChain(tag: string): Promise<Chain> {
    const mark = `m0304a-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await scalar(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, mark);
    const userId = await scalar(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador do drill', $2, 'active') RETURNING id`,
      tenantId,
      `${mark}@example.com`,
    );
    const profileId = await scalar(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil do drill', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const processId = await scalar(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
          entered_at, frozen_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade do drill', true, 'Placa adulterada', 'ACTIVE_CUSTODY',
               now() - interval '2 hours', NULL, 1, $3) RETURNING id`,
      tenantId,
      profileId,
      "a".repeat(64),
    );
    const accountId = await scalar(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, $2, 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
      `Caixa do drill ${mark}`,
    );
    const titleId = await scalar(
      `INSERT INTO financial_titles
         (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount,
          status, competencia, source_type, source_id, created_by, updated_by)
       VALUES ($1::uuid, 'receivable', 'other', 'Responsavel nao identificado', 150, 'BRL', now(), now(), 0,
               'open', '2027-01', 'impound_process', $2::uuid, $3::uuid, $3::uuid) RETURNING id`,
      tenantId,
      processId,
      userId,
    );
    const entryId = await insertEntry({ tenantId, accountId, titleId, userId }, `drill-${randomUUID()}`);
    const chargeId = await insertCharge({ tenantId, processId });
    return { tenantId, processId, accountId, titleId, entryId, chargeId, userId };
  }

  /** Pais mínimos de cada INSERT auxiliar — a cadeia completa só existe ao fim do seedChain. */
  type EntryParent = Pick<Chain, "tenantId" | "accountId" | "titleId" | "userId">;
  type ChargeParent = Pick<Chain, "tenantId" | "processId">;

  /** Recebimento adicional na MESMA cadeia (idempotência por client_action_id do financial_entries). */
  async function insertEntry(c: EntryParent, clientActionId: string): Promise<string> {
    return scalar(
      `INSERT INTO financial_entries
         (tenant_id, account_id, title_id, direction, amount, currency, payment_method, occurred_at,
          competencia, client_action_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'in', 150, 'BRL', 'cash', now(), '2027-01', $4, $5::uuid, $5::uuid)
       RETURNING id`,
      c.tenantId,
      c.accountId,
      c.titleId,
      clientActionId,
      c.userId,
    );
  }

  /** Encargo adicional no MESMO processo (uma baixa por linha exige linhas distintas). */
  async function insertCharge(c: ChargeParent, kind: string = "ADDITIONAL"): Promise<string> {
    return scalar(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
       VALUES ($1::uuid, $2::uuid, $3, 1, 150, 150, 'BRL') RETURNING id`,
      c.tenantId,
      c.processId,
      kind,
    );
  }

  type ActInput = {
    actorUserId?: string;
    clientActionId?: string;
    entryId?: string;
    chargeId?: string;
    amount?: number;
    fingerprint?: string;
    paymentMethod?: string;
  };

  /** Um ato completo (recibo + UMA baixa de linha), exatamente como o serviço grava dentro da transação. */
  async function insertAct(c: Chain, input: ActInput = {}): Promise<string> {
    const settlementId = await scalar(
      `INSERT INTO impound_manual_settlements
         (tenant_id, process_id, actor_user_id, client_action_id, request_fingerprint, title_id, entry_id,
          account_id, payment_method, amount, paid_at, receipt_snapshot, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::uuid, $7::uuid, $8::uuid, $9, $10, now(),
               '{"version":1}'::jsonb, $3::uuid) RETURNING id`,
      c.tenantId,
      c.processId,
      input.actorUserId ?? c.userId,
      input.clientActionId ?? `drill-${randomUUID()}`,
      input.fingerprint ?? randomUUID().replace(/-/g, "").padEnd(64, "0").slice(0, 64),
      c.titleId,
      input.entryId ?? c.entryId,
      c.accountId,
      input.paymentMethod ?? "cash",
      input.amount ?? 150,
    );
    await run(
      `INSERT INTO impound_manual_settlement_lines (tenant_id, settlement_id, charge_id, amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4)`,
      c.tenantId,
      settlementId,
      input.chargeId ?? c.chargeId,
      input.amount ?? 150,
    );
    return settlementId;
  }

  /**
   * Limpeza entre os casos: as duas tabelas são SÓ-INSERÇÃO (é o que o caso (b) prova), então apagar linha
   * exige desligar o gatilho — privilégio de superusuário, usado apenas aqui, na base DESCARTÁVEL do drill,
   * e religado em seguida. Ordem de FK: linhas antes dos atos.
   */
  async function clearActRows(): Promise<void> {
    for (const table of [LINES, SETTLEMENTS]) {
      await db!.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${table}_block_mutation"`);
      try {
        await db!.$executeRawUnsafe(`DELETE FROM "${table}"`);
      } finally {
        await db!.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${table}_block_mutation"`);
      }
    }
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) {
      // A base derrubada é SEMPRE a derivada e validada neste drill — nunca um nome vindo de fora.
      assert.match(createdDatabase, /^[a-z0-9_]+_drill_[a-f0-9]+$/, "só a base derivada pelo drill é derrubada");
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });
  test("T-08/T-09 (a): `migrate deploy` real em base própria — catálogo completo das duas tabelas novas", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    targetUrl = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: targetUrl },
      stdio: "pipe",
    });
    db = createPrismaClient(targetUrl);
    // A volta desfaz da mais nova para a mais antiga (decisão do coordenador), pelo rodapé de cada
    // migração dependente — nunca CASCADE:
    // - 20270114090400 e 20270114090300 penduram FKs novos em impound_payment_receipts: sem os
    //   rodapés delas o DROP TABLE do rollback on-line morre em 2BP01;
    // - 20270114090000 trocou o method_chk pela versão que referencia origin: o rollback on-line
    //   derruba a coluna origin e o CHECK novo cai junto — o rodapé devolve o CHECK EXATO da 04a,
    //   e a recusa por método inválido do T-08(b) volta a valer no banco;
    // - 20270114070100 põe attachment_guard_receipt_snapshot em impound_manual_settlements: sem o
    //   rodapé dela o catálogo contaria 3 gatilhos onde a 04a criou 2 (FULL.triggers).
    for (const migration of [
      "20270114090400_vehicle_margin_reversal",
      "20270114090300_vehicle_connect_notice",
      "20270114090000_impound_manual_counter_received",
      "20270114070100_attachment_purge_live_references",
    ]) {
      const rollback = readFileSync(path.join(ROOT, "prisma/migrations", migration, "migration.sql"), "utf8").replace(/\r\n/g, "\n")
        .split("-- ROLLBACK SQL\n")[1]?.split("\n").filter((line) => line.startsWith("-- ")).map((line) => line.slice(3)).join("\n");
      assert.ok(rollback, `${migration} traz o rodapé -- ROLLBACK SQL`);
      await db!.$transaction(splitMigrationStatements(rollback).map(({ text }) => db!.$executeRawUnsafe(text)));
    }
    // Reposiciona apenas o esquema descartável antes da migração exercitada neste drill.
    const onlineDown = readFileSync(path.join(ROOT, "prisma/migrations/20270104110000_online_settlement_facts/migration.sql"), "utf8").replace(/\r\n/g, "\n")
      .split("-- ROLLBACK SQL\n")[1]?.split("\n").filter((line) => line.startsWith("-- ")).map((line) => line.slice(3)).join("\n");
    assert.ok(onlineDown);
    const onlineDownStatements = splitMigrationStatements(onlineDown).map(({ text }) => text);
    await db!.$transaction(onlineDownStatements.map((sql: string) => db!.$executeRawUnsafe(sql)));

    // B-LEG-M03-08a trocou o índice "uma baixa por linha" por um gatilho. Esta suíte é o drill da 04a: a volta escrita no
    // rodapé da 08a devolve o estado que a 04a criou (e é provada aqui de novo); as definições da 08a têm o drill delas.
    const later = readFileSync(path.join(ROOT, "prisma/migrations/20261223130000_m03_08a_settlement_reversal/migration.sql"), "utf8").replace(/\r\n/g, "\n");
    const undoLater = later.slice(later.indexOf("-- ROLLBACK")).split("\n").filter((line) => /^-- (DROP|CREATE) /.test(line)).map((line) => line.slice(3).replace(/;\s*$/, ""));
    assert.equal(undoLater.length, 7, "o rodapé da 08a");
    await db.$transaction(undoLater.map((sql: string) => db!.$executeRawUnsafe(sql)));

    const applied = (await run(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada UMA vez pelo deploy");
    assert.deepEqual(await catalog(), FULL, "2 tabelas, RLS ENABLE+FORCE em cada uma, políticas, índices, gatilhos e a função");

    // T-08: objeto de banco pelo NOME e pelo TEXTO INTEIRO normalizado — incluindo o predicado PARCIAL do
    // índice pré-existente de financial_entries (M-03 não pode trocar o texto sem ficar vermelho).
    const expected: ReadonlyArray<readonly [string, string, string]> = [
      [
        SETTLEMENTS,
        ACTION_KEY,
        `CREATE UNIQUE INDEX impound_manual_settlements_actor_action_key ON public.impound_manual_settlements USING btree (tenant_id, actor_user_id, client_action_id)`,
      ],
      [
        SETTLEMENTS,
        ENTRY_KEY,
        `CREATE UNIQUE INDEX impound_manual_settlements_entry_key ON public.impound_manual_settlements USING btree (tenant_id, entry_id)`,
      ],
      [
        LINES,
        LINE_CHARGE_KEY,
        `CREATE UNIQUE INDEX impound_manual_settlement_lines_charge_key ON public.impound_manual_settlement_lines USING btree (tenant_id, charge_id)`,
      ],
      [
        "financial_entries",
        ENTRIES_ACTIVE_KEY,
        `CREATE UNIQUE INDEX financial_entries_title_client_action_active_key ON public.financial_entries USING btree (tenant_id, title_id, client_action_id) WHERE ((client_action_id IS NOT NULL) AND (deleted_at IS NULL))`,
      ],
    ];
    for (const [table, indexName, definition] of expected) {
      const rows = (await run(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2`,
        table,
        indexName,
      )) as Array<{ indexdef: string }>;
      assert.equal(rows.length, 1, `um índice chamado ${indexName}`);
      assert.equal(rows[0]!.indexdef.replace(/\s+/g, " ").trim(), definition, `indexdef inteiro de ${indexName}`);
    }

    // Política pelo texto inteiro (USING e WITH CHECK) nas duas tabelas.
    const policies = (await run(
      `SELECT tablename, policyname, cmd, permissive, qual, with_check FROM pg_policies
        WHERE schemaname = 'public' AND tablename IN ($1, $2) ORDER BY tablename`,
      SETTLEMENTS,
      LINES,
    )) as Array<{ tablename: string; policyname: string; cmd: string; permissive: string; qual: string; with_check: string }>;
    assert.deepEqual(
      policies.map((policy) => [policy.tablename, policy.policyname, policy.cmd, policy.permissive]),
      [
        [LINES, `${LINES}_tenant_isolation`, "ALL", "PERMISSIVE"],
        [SETTLEMENTS, `${SETTLEMENTS}_tenant_isolation`, "ALL", "PERMISSIVE"],
      ],
      "uma política ALL PERMISSIVE por tabela nova, pelo nome",
    );
    const isolation = `(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)`;
    for (const policy of policies) {
      assert.equal(policy.qual, isolation, `USING inteiro de ${policy.policyname}`);
      assert.equal(policy.with_check, isolation, `WITH CHECK inteiro de ${policy.policyname}`);
    }

    // CHECKs do ato pelo texto inteiro (valor > 0, fingerprint sha-256, meio de pagamento, tamanho da chave).
    const checks = (await run(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'public.impound_manual_settlements'::regclass AND contype = 'c' ORDER BY conname`,
    )) as Array<{ conname: string; def: string }>;
    assert.deepEqual(
      checks.map((check) => `${check.conname} ${check.def.replace(/\s+/g, " ").trim()}`),
      [
        `impound_manual_settlements_action_chk CHECK (((char_length(client_action_id) >= 1) AND (char_length(client_action_id) <= 120)))`,
        `impound_manual_settlements_amount_chk CHECK ((amount > (0)::numeric))`,
        `impound_manual_settlements_fingerprint_chk CHECK ((request_fingerprint ~ '^[0-9a-f]{64}$'::text))`,
        `impound_manual_settlements_method_chk CHECK ((payment_method = ANY (ARRAY['cash'::text, 'pix'::text, 'boleto'::text, 'card'::text, 'transfer'::text])))`,
      ],
      "os 4 CHECKs do ato, por nome e texto inteiro",
    );
  });
  test("T-08 (b): gatilho só-inserção barra UPDATE e DELETE; os únicos, os CHECKs e a FK composta valem no banco", async () => {
    assert.ok(db, "depende do (a)");
    const c = await seedChain("b");
    const clientActionId = `drill-${randomUUID()}`;
    const settlementId = await insertAct(c, { clientActionId });

    for (const [table, column] of [
      [SETTLEMENTS, "id"],
      [LINES, "settlement_id"],
    ] as const) {
      await assert.rejects(
        db!.$executeRawUnsafe(`UPDATE "${table}" SET tenant_id = tenant_id WHERE ${column} = $1::uuid`, settlementId),
        (error: unknown) => /append-only/.test(String(error)),
        `UPDATE barrado pelo gatilho em ${table}`,
      );
      await assert.rejects(
        db!.$executeRawUnsafe(`DELETE FROM "${table}" WHERE ${column} = $1::uuid`, settlementId),
        (error: unknown) => /append-only/.test(String(error)),
        `DELETE barrado pelo gatilho em ${table}`,
      );
    }
    const intact = (await run(
      `SELECT (SELECT count(*)::int FROM impound_manual_settlements WHERE id = $1::uuid) AS acts,
              (SELECT count(*)::int FROM impound_manual_settlement_lines WHERE settlement_id = $1::uuid) AS lines`,
      settlementId,
    )) as Array<{ acts: number; lines: number }>;
    assert.deepEqual(intact[0], { acts: 1, lines: 1 }, "ato e linha permanecem intactos");

    // Idempotência do ato: MESMA (organização, ator, chave) não entra duas vezes.
    await assert.rejects(
      insertAct(c, { clientActionId }),
      (error: unknown) => String(error).includes(ACTION_KEY),
      "a chave do ato é única no banco",
    );

    // OUTRO ATOR com a mesma chave NÃO colide — o escopo é organização + ator + chave. É isto que M-04 mede:
    // omitir `actor_user_id` do predicado único torna esta inserção indevidamente colidente.
    const otherActor = randomUUID();
    const secondEntry = await insertEntry(c, `drill-${randomUUID()}`);
    const secondCharge = await insertCharge(c);
    await insertAct(c, { clientActionId, actorUserId: otherActor, entryId: secondEntry, chargeId: secondCharge });

    // Outra ORGANIZAÇÃO, mesma chave e mesmo ator: também não colide.
    const other = await seedChain("b-outra");
    await insertAct(other, { clientActionId, actorUserId: otherActor });

    // Um ato por recebimento: o mesmo entry_id não é reaproveitado por outra quitação.
    await assert.rejects(
      insertAct(c, { entryId: secondEntry }),
      (error: unknown) => String(error).includes(ENTRY_KEY),
      "o recebimento é único por ato",
    );

    // UMA baixa por linha do ledger: encargo já baixado por outro ato não é baixado de novo.
    const thirdEntry = await insertEntry(c, `drill-${randomUUID()}`);
    await assert.rejects(
      insertAct(c, { entryId: thirdEntry, chargeId: secondCharge }),
      (error: unknown) => String(error).includes(LINE_CHARGE_KEY),
      "uma baixa por linha do ledger",
    );

    // CHECKs no banco, não só no texto da migração.
    await assert.rejects(
      insertAct(c, { amount: 0 }),
      (error: unknown) => String(error).includes("impound_manual_settlements_amount_chk"),
      "amount > 0",
    );
    await assert.rejects(
      insertAct(c, { fingerprint: "0".repeat(63) }),
      (error: unknown) => String(error).includes("impound_manual_settlements_fingerprint_chk"),
      "fingerprint sha-256 (64 hex)",
    );
    await assert.rejects(
      insertAct(c, { paymentMethod: "cheque" }),
      (error: unknown) => String(error).includes("impound_manual_settlements_method_chk"),
      "meio de pagamento do catálogo",
    );
    await assert.rejects(
      insertAct(c, { clientActionId: "x".repeat(121) }),
      (error: unknown) => String(error).includes("impound_manual_settlements_action_chk"),
      "tamanho da chave de ação",
    );

    // FK composta tenant-first: ato da organização A apontando para processo da organização B é recusado
    // (recebimento e encargo novos, para que a única falha possível seja a FK cruzada).
    const fourthEntry = await insertEntry(c, `drill-${randomUUID()}`);
    const fourthCharge = await insertCharge(c);
    await assert.rejects(
      insertAct({ ...c, processId: other.processId }, { entryId: fourthEntry, chargeId: fourthCharge }),
      (error: unknown) => String(error).includes("impound_manual_settlements_tenant_id_process_id_fkey"),
      "referência cruzada entre organizações é recusada pela FK composta",
    );
  });

  test("T-08 (c): a idempotência PARCIAL de financial_entries vale por DML adversarial, não só por string", async () => {
    assert.ok(db, "depende do (a)");
    const c = await seedChain("c");
    // Título próprio e folgado, SEM origem — o índice parcial de origem
    // (financial_titles_source_direction_active_key) já está ocupado pelo título da cadeia semeada, e o que
    // está em prova aqui é o PREDICADO do índice de financial_entries, não o saldo nem a origem do título.
    const titleId = await scalar(
      `INSERT INTO financial_titles
         (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount,
          status, competencia, created_by, updated_by)
       VALUES ($1::uuid, 'receivable', 'other', 'Responsavel nao identificado', 1000, 'BRL', now(), now(), 0,
               'open', '2027-01', $2::uuid, $2::uuid) RETURNING id`,
      c.tenantId,
      c.userId,
    );
    const clientActionId = `drill-${randomUUID()}`;
    const insertEntryOnTitle = (): Promise<string> =>
      scalar(
        `INSERT INTO financial_entries
           (tenant_id, account_id, title_id, direction, amount, currency, payment_method, occurred_at,
            competencia, client_action_id, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'in', 10, 'BRL', 'cash', now(), '2027-01', $4, $5::uuid, $5::uuid)
         RETURNING id`,
        c.tenantId,
        c.accountId,
        titleId,
        clientActionId,
        c.userId,
      );

    const first = await insertEntryOnTitle();
    // Duas ATIVAS com o mesmo triplo: colisão pelo nome do índice.
    await assert.rejects(
      insertEntryOnTitle(),
      (error: unknown) => String(error).includes(ENTRIES_ACTIVE_KEY),
      "duas ativas com a mesma chave colidem",
    );
    // Estorno/baixa lógica: a linha SAI do predicado parcial (`deleted_at IS NULL`) e a mesma chave volta a
    // ser aceitável. É exatamente isto que M-03 quebra ao retirar a condição de ativo do predicado — por isso
    // a prova é por DML, não só pelo texto do indexdef.
    await db!.$executeRawUnsafe(`UPDATE financial_entries SET deleted_at = now() WHERE id = $1::uuid`, first);
    const second = await insertEntryOnTitle();
    assert.notEqual(second, first, "fora do predicado parcial, o replay cria OUTRO recebimento");
    await assert.rejects(
      insertEntryOnTitle(),
      (error: unknown) => String(error).includes(ENTRIES_ACTIVE_KEY),
      "com duas ativas a chave volta a colidir",
    );
  });
  test("T-08 (d): RLS FORÇADO — papel NOSUPERUSER sem BYPASSRLS não lê sem GUC e não cruza organização", async () => {
    assert.ok(db, "depende do (a)");
    await clearActRows();
    const a = await seedChain("rls-a");
    const b = await seedChain("rls-b");
    await insertAct(a);
    const actB = await insertAct(b);
    // Encargo livre em B: na inserção cruzada abaixo a FK É satisfatória, então só o WITH CHECK pode recusar.
    const spareChargeB = await insertCharge(b);

    const role = await createEphemeralRole(db!, targetUrl);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o papel de runtime não é superusuário nem ignora RLS");

      const unseen = (await role.client.$queryRawUnsafe(
        `SELECT (SELECT count(*)::int FROM impound_manual_settlements) AS acts,
                (SELECT count(*)::int FROM impound_manual_settlement_lines) AS lines`,
      )) as Array<{ acts: number; lines: number }>;
      assert.deepEqual(unseen[0], { acts: 0, lines: 0 }, "sem GUC, zero linhas nas duas tabelas");
      await assert.rejects(
        role.client.$executeRawUnsafe(
          `INSERT INTO impound_manual_settlements
             (tenant_id, process_id, actor_user_id, client_action_id, request_fingerprint, title_id, entry_id,
              account_id, payment_method, amount, paid_at, receipt_snapshot, created_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::uuid, $7::uuid, $8::uuid, 'cash', 150, now(),
                   '{"version":1}'::jsonb, $3::uuid)`,
          a.tenantId,
          a.processId,
          a.userId,
          `sem-guc-${randomUUID()}`,
          "0".repeat(64),
          a.titleId,
          a.entryId,
          a.accountId,
        ),
        (error: unknown) => /row-level security policy/i.test(String(error)),
        "sem GUC a inserção é recusada pela política — FORCE RLS vale também para o dono da tabela",
      );

      const { withTenantRls } = await import("../src/database/rls.js");
      const visible = `SELECT (SELECT count(*)::int FROM impound_manual_settlements) AS acts,
                              (SELECT max(tenant_id::text) FROM impound_manual_settlements) AS "settlementTenant",
                              (SELECT count(*)::int FROM impound_manual_settlement_lines) AS lines,
                              (SELECT max(tenant_id::text) FROM impound_manual_settlement_lines) AS "lineTenant"`;
      const viaA = (await withTenantRls(role.client, a.tenantId, async (tx) => tx.$queryRawUnsafe(visible))) as Array<{
        acts: number;
        settlementTenant: string;
        lines: number;
        lineTenant: string;
      }>;
      assert.deepEqual(
        viaA[0],
        { acts: 1, settlementTenant: a.tenantId, lines: 1, lineTenant: a.tenantId },
        "com o GUC de A, só as linhas de A — nas duas tabelas",
      );
      const viaB = (await withTenantRls(role.client, b.tenantId, async (tx) => tx.$queryRawUnsafe(visible))) as Array<{
        acts: number;
        settlementTenant: string;
        lines: number;
        lineTenant: string;
      }>;
      assert.deepEqual(
        viaB[0],
        { acts: 1, settlementTenant: b.tenantId, lines: 1, lineTenant: b.tenantId },
        "com o GUC de B, só as linhas de B — o cruzamento não existe em nenhum dos dois sentidos",
      );

      await assert.rejects(
        withTenantRls(role.client, a.tenantId, (tx) =>
          tx.$executeRawUnsafe(
            `INSERT INTO impound_manual_settlement_lines (tenant_id, settlement_id, charge_id, amount)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 150)`,
            b.tenantId,
            actB,
            spareChargeB,
          ),
        ),
        (error: unknown) => /row-level security policy/i.test(String(error)),
        "com o GUC de A, inserir linha de B é recusado pelo WITH CHECK (a FK era satisfatória)",
      );
    } finally {
      await role.drop();
    }
  });

  test("T-09 (e): a descida do runbook devolve o estado anterior e o replay do corpo converge", async () => {
    assert.ok(db, "depende do (a)");
    await clearActRows();
    await db!.$transaction(rollbackStatements().map((sql: string) => db!.$executeRawUnsafe(sql)));
    assert.deepEqual(
      await catalog(),
      EMPTY,
      "a descida tira TUDO o que a fatia criou (tabelas, RLS, políticas, índices, gatilhos e a função)",
    );
    const sentinel = (await run(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND c.relname IN ('financial_titles', 'financial_entries', 'process_charges', 'impound_processes')`,
    )) as Array<{ n: number }>;
    assert.equal(sentinel[0]!.n, 4, "as tabelas anteriores ao bloco permanecem — a volta é compensação, não DROP de dado");
    await db!.$transaction(bodyStatements().map((sql: string) => db!.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), REPLAY, "o replay do corpo converge para o mesmo estado do deploy");
  });

  test("T-09 (f): todo prefixo quebrado é atômico — nenhuma sentença fica aplicada pela metade", async () => {
    assert.ok(db, "depende do (a)");
    await clearActRows();
    await db!.$transaction(rollbackStatements().map((sql: string) => db!.$executeRawUnsafe(sql)));
    const statements = bodyStatements();
    assert.ok(statements.length >= 20, "a migração tem uma sequência material de DDL");
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM m03_04a_prefix_failure_${k}`];
      await assert.rejects(
        db!.$transaction(broken.map((sql: string) => db!.$executeRawUnsafe(sql))),
        `prefixo k=${k} tem de falhar`,
      );
      assert.deepEqual(await catalog(), EMPTY, `prefixo k=${k} não deixa resíduo — BEGIN/COMMIT fecha tudo`);
    }
    await db!.$transaction(statements.map((sql: string) => db!.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), REPLAY, "o corpo inteiro reaplica depois do drill de prefixo");
  });
}