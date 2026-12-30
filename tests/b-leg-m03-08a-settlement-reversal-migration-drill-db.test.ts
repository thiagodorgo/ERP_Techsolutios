// B-LEG-M03-08a · T-09 — drill da migração do estorno da quitação, em BASE PRÓPRIA (molde: b-leg-m03-04a-migration-drill).
//   (a) `migrate deploy` real; índices, gatilhos, funções, CHECKs e política pelo NOME e pelo TEXTO INTEIRO; RLS forçada;
//   (b) só inserção; um estorno por recibo; UM ato vigente por cobrança — antes, durante e depois do estorno;
//   (c) RLS sob papel NOSUPERUSER NOBYPASSRLS;
//   (d) a volta atrás devolve o índice antigo com recibos gravados, o corpo reaplica, e todo prefixo quebrado é atômico;
//   (f) 20261230130000_settlement_reversal_zero_reopened: a contagem passa a aceitar 0, e só isso; prefixo atômico; a volta recusa com 0 gravado.
//   (e) depois de uma cobrança quitada duas vezes, a volta atrás FALHA inteira (o limite escrito no rodapé).
import "dotenv/config";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261223130000_m03_08a_settlement_reversal";
const REVERSALS = "impound_settlement_reversals";
const LINES = "impound_manual_settlement_lines";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const ZERO_MIGRATION_NAME = "20261230130000_settlement_reversal_zero_reopened";
const zeroSql = readFileSync(path.join(ROOT, "prisma", "migrations", ZERO_MIGRATION_NAME, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const zeroBody = zeroSql.slice(zeroSql.indexOf("BEGIN;") + 6, zeroSql.indexOf("\nCOMMIT;")).split(";").map((statement) => statement.trim()).filter(Boolean);
const zeroRollback = zeroSql.slice(zeroSql.indexOf("-- ROLLBACK")).split("\n").filter((line) => line.startsWith("-- ALTER ")).map((line) => line.slice(3).replace(/;\s*$/, ""));
const flat = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Sentenças do corpo, respeitando `$fn$ … $fn$` (o `;` do plpgsql não separa sentença). */
function bodyStatements(): string[] {
  const body = sql.slice(sql.indexOf("BEGIN;") + 6, sql.indexOf("\nCOMMIT;")).split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const parts = body.split("$fn$");
  const statements: string[] = [];
  let current = "";
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      current += `$fn$${part}$fn$`;
      return;
    }
    const pieces = part.split(";");
    pieces.forEach((piece, position) => {
      current += piece;
      if (position < pieces.length - 1) {
        if (current.trim()) statements.push(current.trim());
        current = "";
      }
    });
  });
  assert.equal(current.trim(), "", "o corpo termina em `;`");
  return statements;
}

/** O rodapé `-- ROLLBACK`, uma sentença por linha comentada. */
function rollbackStatements(): string[] {
  return sql.slice(sql.indexOf("-- ROLLBACK")).split("\n").filter((line) => /^-- (DROP|CREATE) /.test(line)).map((line) => line.slice(3).replace(/;\s*$/, ""));
}

test("T-09 (estático): transação explícita, só acréscimo mais a troca de UM índice, e a volta escrita", () => {
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  const statements = bodyStatements();
  const drops = statements.filter((statement) => /\b(DROP|TRUNCATE)\b/i.test(statement) || /^\s*(UPDATE|DELETE)\b/i.test(statement));
  assert.deepEqual(drops, [`DROP INDEX "impound_manual_settlement_lines_charge_key"`], "a única retirada é a do índice trocado");
  const guard = statements.findIndex((statement) => statement.startsWith(`CREATE TRIGGER "impound_settlement_line_single_active"`));
  assert.ok(guard >= 0 && guard < statements.indexOf(drops[0]!), "o gatilho novo já está de pé quando o índice cai");
  assert.equal(rollbackStatements().length, 7);
});

test("contagem zero (estático): só a troca do CHECK, em transação, com a volta escrita", () => {
  assert.match(zeroSql, /^BEGIN;/m);
  assert.match(zeroSql, /^COMMIT;/m);
  assert.equal(zeroBody.length, 2);
  assert.ok(zeroBody.every((statement) => /^ALTER TABLE "impound_settlement_reversals" (DROP|ADD) CONSTRAINT "impound_settlement_reversals_count_chk"/.test(statement)));
  assert.equal(zeroRollback.length, 2);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("migracao: objetos exatos, so insercao e volta atras", { skip: "Defina DATABASE_URL com permissão de CREATE DATABASE." });
} else {
  process.env.LOG_LEVEL = "silent";
  let admin: any;
  let db: any;
  let database: string | undefined;
  let targetUrl = "";

  after(async () => {
    await db?.$disconnect();
    if (admin && database) {
      assert.match(database, /_drill_[a-f0-9]+$/, "só a base derivada pelo drill é derrubada");
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  const rows = (statement: string, ...params: unknown[]): Promise<Array<Record<string, any>>> => db.$queryRawUnsafe(statement, ...params);
  const id = async (statement: string, ...params: unknown[]): Promise<string> => (await rows(statement, ...params))[0]!.id as string;
  const apply = (statements: readonly string[]): Promise<unknown> => db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));

  /** Tudo o que a fatia cria ou troca, por nome e definição inteira. */
  async function catalog(): Promise<Record<string, string[]>> {
    const list = async (statement: string): Promise<string[]> => (await rows(statement)).map((row) => flat(String(row.d)));
    return {
      reversalIndexes: await list(`SELECT indexdef AS d FROM pg_indexes WHERE schemaname = 'public' AND tablename = '${REVERSALS}' ORDER BY indexname`),
      lineIndexes: await list(`SELECT indexdef AS d FROM pg_indexes WHERE schemaname = 'public' AND tablename = '${LINES}' ORDER BY indexname`),
      triggers: await list(`SELECT pg_get_triggerdef(t.oid) AS d FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relname IN ('${REVERSALS}', '${LINES}') ORDER BY t.tgname`),
      constraints: await list(`SELECT conname || ' ' || pg_get_constraintdef(c.oid) AS d FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE t.relname = '${REVERSALS}' AND c.contype <> 'n' ORDER BY conname`),
      policies: await list(`SELECT policyname || ' ' || cmd || ' ' || permissive || ' ' || qual || ' ' || with_check AS d FROM pg_policies WHERE tablename = '${REVERSALS}'`),
      rls: await list(`SELECT relrowsecurity::text || relforcerowsecurity::text AS d FROM pg_class WHERE relname = '${REVERSALS}' AND relkind = 'r'`),
      functions: await list(`SELECT proname || ' ' || prosecdef::text || ' ' || prosrc AS d FROM pg_proc WHERE proname = 'impound_settlement_line_single_active'`),
    };
  }

  const PREFIX = "ON public.impound_settlement_reversals USING btree";
  const LINE = "ON public.impound_manual_settlement_lines USING btree";
  const ISOLATION = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  const fk = (columns: string, target: string, key = "tenant_id, id") =>
    `FOREIGN KEY (${columns}) REFERENCES ${target}(${key}) ON UPDATE CASCADE ON DELETE RESTRICT`;
  const FULL = {
    reversalIndexes: [
      `CREATE UNIQUE INDEX impound_settlement_reversals_actor_action_key ${PREFIX} (tenant_id, actor_user_id, client_action_id)`,
      `CREATE UNIQUE INDEX impound_settlement_reversals_counter_entry_key ${PREFIX} (tenant_id, counter_entry_id)`,
      `CREATE UNIQUE INDEX impound_settlement_reversals_pkey ${PREFIX} (id)`,
      `CREATE UNIQUE INDEX impound_settlement_reversals_settlement_key ${PREFIX} (tenant_id, settlement_id)`,
      `CREATE UNIQUE INDEX impound_settlement_reversals_tenant_id_id_key ${PREFIX} (tenant_id, id)`,
      `CREATE INDEX impound_settlement_reversals_tenant_id_process_id_idx ${PREFIX} (tenant_id, process_id)`,
    ],
    lineIndexes: [
      `CREATE UNIQUE INDEX impound_manual_settlement_lines_pkey ${LINE} (id)`,
      `CREATE UNIQUE INDEX impound_manual_settlement_lines_settlement_charge_key ${LINE} (tenant_id, settlement_id, charge_id)`,
      `CREATE INDEX impound_manual_settlement_lines_tenant_id_charge_id_idx ${LINE} (tenant_id, charge_id)`,
      `CREATE UNIQUE INDEX impound_manual_settlement_lines_tenant_id_id_key ${LINE} (tenant_id, id)`,
      `CREATE INDEX impound_manual_settlement_lines_tenant_id_settlement_id_idx ${LINE} (tenant_id, settlement_id)`,
    ],
    triggers: [
      `CREATE TRIGGER impound_manual_settlement_lines_block_mutation BEFORE DELETE OR UPDATE ON public.impound_manual_settlement_lines FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation()`,
      `CREATE TRIGGER impound_settlement_line_single_active BEFORE INSERT ON public.impound_manual_settlement_lines FOR EACH ROW EXECUTE FUNCTION impound_settlement_line_single_active()`,
      `CREATE TRIGGER impound_settlement_reversals_block_mutation BEFORE DELETE OR UPDATE ON public.impound_settlement_reversals FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation()`,
    ],
    constraints: [
      `impound_settlement_reversals_action_chk CHECK (((char_length(client_action_id) >= 1) AND (char_length(client_action_id) <= 120)))`,
      `impound_settlement_reversals_count_chk CHECK ((reopened_charge_count > 0))`,
      `impound_settlement_reversals_fingerprint_chk CHECK ((request_fingerprint ~ '^[0-9a-f]{64}$'::text))`,
      `impound_settlement_reversals_pkey PRIMARY KEY (id)`,
      `impound_settlement_reversals_reason_chk CHECK (((char_length(btrim(reason)) >= 3) AND (char_length(btrim(reason)) <= 500)))`,
      `impound_settlement_reversals_tenant_id_counter_entry_id_fkey ${fk("tenant_id, counter_entry_id", "financial_entries")}`,
      `impound_settlement_reversals_tenant_id_fkey ${fk("tenant_id", "tenants", "id")}`,
      `impound_settlement_reversals_tenant_id_original_entry_id_fkey ${fk("tenant_id, original_entry_id", "financial_entries")}`,
      `impound_settlement_reversals_tenant_id_process_id_fkey ${fk("tenant_id, process_id", "impound_processes")}`,
      `impound_settlement_reversals_tenant_id_settlement_id_fkey ${fk("tenant_id, settlement_id", "impound_manual_settlements")}`,
      `impound_settlement_reversals_tenant_id_title_id_fkey ${fk("tenant_id, title_id", "financial_titles")}`,
    ],
    policies: [`impound_settlement_reversals_tenant_isolation ALL PERMISSIVE ${ISOLATION} ${ISOLATION}`],
    rls: ["truetrue"],
    functions: [
      flat(`impound_settlement_line_single_active false ${sql.split("$fn$")[1]!}`),
    ],
  };
  const PREVIOUS = {
    reversalIndexes: [],
    lineIndexes: [
      `CREATE UNIQUE INDEX impound_manual_settlement_lines_charge_key ${LINE} (tenant_id, charge_id)`,
      FULL.lineIndexes[0]!,
      FULL.lineIndexes[3]!,
      FULL.lineIndexes[4]!,
    ],
    triggers: [FULL.triggers[0]!],
    constraints: [],
    policies: [],
    rls: [],
    functions: [],
  };

  type Chain = { tenantId: string; userId: string; processId: string; accountId: string; titleId: string; chargeId: string };

  async function seedChain(tag: string): Promise<Chain> {
    const mark = `m0308a-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await id(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, mark);
    const userId = await id(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador', $2, 'active') RETURNING id`, tenantId, `${mark}@example.invalid`);
    const profileId = await id(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const processId = await id(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status) VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY') RETURNING id`,
      tenantId, profileId,
    );
    const accountId = await id(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active) VALUES ($1::uuid, 'Caixa', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    const titleId = await id(
      `INSERT INTO financial_titles (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount, status, competencia, created_by, updated_by)
       VALUES ($1::uuid, 'receivable', 'other', 'Pagador', 150, 'BRL', now(), now(), 0, 'open', '2027-01', $2::uuid, $2::uuid) RETURNING id`,
      tenantId, userId,
    );
    return { tenantId, userId, processId, accountId, titleId, chargeId: await charge({ tenantId, processId }) };
  }
  const charge = (c: { tenantId: string; processId: string }): Promise<string> =>
    id(`INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'ADDITIONAL', 1, 150, 150, 'BRL') RETURNING id`, c.tenantId, c.processId);
  const entry = (c: Chain, direction = "in"): Promise<string> =>
    id(
      `INSERT INTO financial_entries (tenant_id, account_id, direction, amount, currency, payment_method, occurred_at, competencia, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, 150, 'BRL', 'cash', now(), '2027-01', $4::uuid, $4::uuid) RETURNING id`,
      c.tenantId, c.accountId, direction, c.userId,
    );
  const line = (c: Chain, settlementId: string, chargeId: string): Promise<number> =>
    db.$executeRawUnsafe(`INSERT INTO ${LINES} (tenant_id, settlement_id, charge_id, amount) VALUES ($1::uuid, $2::uuid, $3::uuid, 150)`, c.tenantId, settlementId, chargeId);

  async function act(c: Chain, chargeId?: string): Promise<{ id: string; entryId: string }> {
    const entryId = await entry(c);
    const settlementId = await id(
      `INSERT INTO impound_manual_settlements (tenant_id, process_id, actor_user_id, client_action_id, request_fingerprint, title_id, entry_id, account_id, payment_method, amount, paid_at, receipt_snapshot, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, repeat('0', 64), $5::uuid, $6::uuid, $7::uuid, 'cash', 150, now(), '{"version":1}'::jsonb, $3::uuid) RETURNING id`,
      c.tenantId, c.processId, c.userId, randomUUID(), c.titleId, entryId, c.accountId,
    );
    if (chargeId) await line(c, settlementId, chargeId);
    return { id: settlementId, entryId };
  }

  async function reversal(c: Chain, settlement: { id: string; entryId: string }, over: Record<string, unknown> = {}): Promise<string> {
    const value = { reason: "Lançada no veículo errado", key: randomUUID(), print: "0".repeat(64), count: 1, processId: c.processId, ...over };
    return id(
      `INSERT INTO ${REVERSALS} (tenant_id, process_id, settlement_id, title_id, original_entry_id, counter_entry_id, actor_user_id, client_action_id, request_fingerprint, reason, reopened_charge_count, occurred_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8, $9, $10, $11::int, now()) RETURNING id`,
      c.tenantId, value.processId, settlement.id, c.titleId, settlement.entryId, await entry(c, "out"), c.userId, value.key, value.print, value.reason, value.count,
    );
  }

  test("migracao: objetos exatos, so insercao e volta atras", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    const target = new URL(connectionString);
    const base = decodeURIComponent(target.pathname.slice(1)) || "postgres";
    const name = `${base.slice(0, 40)}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    assert.match(name, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    database = name;
    target.pathname = `/${name}`;
    targetUrl = target.toString();
    execFileSync(process.execPath, [createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js"), "migrate", "deploy"], {
      cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe",
    });
    db = createPrismaClient(targetUrl);

    // A volta desfaz da mais nova para a mais antiga (decisão do coordenador): as migrações do
    // veículo penduram FKs novos em impound_payment_receipts (20270114090400 vehicle_margin_return_
    // requests e 20270114090300 vehicle_margin_ledger_entries.payment_receipt_id); sem os rodapés
    // delas, o DROP TABLE do rollback on-line morre em 2BP01. Cada rodapé desfaz só o que a própria
    // migração criou — nunca CASCADE.
    for (const migration of ["20270114090400_vehicle_margin_reversal", "20270114090300_vehicle_connect_notice"]) {
      const rollback = readFileSync(path.join(ROOT, "prisma", "migrations", migration, "migration.sql"), "utf8").replace(/\r\n/g, "\n")
        .split("-- ROLLBACK SQL\n")[1]?.split("\n").filter((line) => line.startsWith("-- ")).map((line) => line.slice(3)).join("\n");
      assert.ok(rollback, `${migration} traz o rodapé -- ROLLBACK SQL`);
      await apply(splitStatements(rollback).map(({ text }) => text));
    }

    // Reposiciona apenas o esquema descartável antes da migração exercitada neste drill.
    const onlineDown = readFileSync(path.join(ROOT, "prisma/migrations/20270104110000_online_settlement_facts/migration.sql"), "utf8").replace(/\r\n/g, "\n")
      .split("-- ROLLBACK SQL\n")[1]?.split("\n").filter((line) => line.startsWith("-- ")).map((line) => line.slice(3)).join("\n");
    assert.ok(onlineDown);
    const onlineDownStatements = splitStatements(onlineDown).map(({ text }) => text);
    await apply(onlineDownStatements);

    // (a) O deploy inteiro termina na contagem >= 0; a volta da migração do zero devolve o que a da 08a criou (> 0).
    const ZERO = { ...FULL, constraints: FULL.constraints.map((item) => item.replace("(reopened_charge_count > 0)", "(reopened_charge_count >= 0)")) };
    assert.notDeepEqual(ZERO, FULL);
    // O deploy traz também o índice do faturamento mensal (20261230150000), de migração posterior: conferido aqui e retirado,
    // porque o replay do corpo do bloco não o recria.
    const monthly = `CREATE INDEX impound_settlement_reversals_tenant_occurred_settlement_idx ${PREFIX} (tenant_id, occurred_at, settlement_id)`;
    assert.deepEqual(await catalog(), { ...ZERO, reversalIndexes: [...ZERO.reversalIndexes, monthly] });
    await apply([`DROP INDEX impound_settlement_reversals_tenant_occurred_settlement_idx`]);
    assert.deepEqual(await catalog(), ZERO);
    await apply(zeroRollback);
    assert.deepEqual(await catalog(), FULL);

    // (b) um ato vigente por cobrança
    const c = await seedChain("b");
    const first = await act(c, c.chargeId);
    const second = await act(c);
    const active = /active settlement|23505|[Uu]nique/;
    await assert.rejects(line(c, second.id, c.chargeId), active, "com ato vigente, a segunda baixa é recusada");
    const reversalId = await reversal(c, first);
    await line(c, second.id, c.chargeId); // estornado o primeiro, a cobrança volta a ser quitável
    const third = await act(c);
    await assert.rejects(line(c, third.id, c.chargeId), active, "e de novo, uma vez só");
    await assert.rejects(line(c, second.id, c.chargeId), active, "nem a mesma linha no mesmo recibo");
    await assert.rejects(reversal(c, first), active, "um estorno por recibo");
    for (const statement of [`UPDATE ${REVERSALS} SET reason = 'outro' WHERE id = $1::uuid`, `DELETE FROM ${REVERSALS} WHERE id = $1::uuid`]) {
      await assert.rejects(db.$executeRawUnsafe(statement, reversalId), /append-only/);
    }
    for (const [over, constraint] of [
      [{ reason: " a " }, "reason_chk"],
      [{ reason: "a".repeat(501) }, "reason_chk"],
      [{ count: 0 }, "count_chk"],
      [{ print: "0".repeat(63) }, "fingerprint_chk"],
      [{ key: "k".repeat(121) }, "action_chk"],
    ] as const) {
      await assert.rejects(reversal(c, third, over), new RegExp(`impound_settlement_reversals_${constraint}`));
    }
    const other = await seedChain("outra");
    await assert.rejects(reversal(c, third, { processId: other.processId }), /tenant_id_process_id_fkey/, "processo de outra organização");

    // (c) RLS
    const otherAct = await act(other, other.chargeId);
    await reversal(other, otherAct);
    const role = await createEphemeralRole(db, targetUrl);
    try {
      const { withTenantRls } = await import("../src/database/rls.js");
      const count = `SELECT count(*)::int AS n, count(DISTINCT tenant_id)::int AS t, max(tenant_id::text) AS owner FROM ${REVERSALS}`;
      assert.equal(((await role.client.$queryRawUnsafe(count)) as Array<{ n: number }>)[0]!.n, 0, "sem contexto, nenhuma linha");
      for (const chain of [c, other]) {
        const [seen] = (await withTenantRls(role.client as never, chain.tenantId, (tx: any) => tx.$queryRawUnsafe(count))) as Array<Record<string, unknown>>;
        assert.deepEqual(seen, { n: 1, t: 1, owner: chain.tenantId });
      }
      await assert.rejects(
        withTenantRls(role.client as never, c.tenantId, (tx: any) =>
          tx.$executeRawUnsafe(
            `INSERT INTO ${REVERSALS} (tenant_id, process_id, settlement_id, title_id, original_entry_id, counter_entry_id, actor_user_id, client_action_id, request_fingerprint, reason, reopened_charge_count, occurred_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $5::uuid, $6::uuid, 'x', repeat('0', 64), 'motivo', 1, now())`,
            other.tenantId, other.processId, otherAct.id, other.titleId, otherAct.entryId, other.userId,
          ),
        ),
        /row-level security/i,
      );
    } finally {
      await role.drop();
    }

    // (e) já há cobrança quitada duas vezes: a volta falha, e falha INTEIRA.
    await assert.rejects(apply(rollbackStatements()), /impound_manual_settlement_lines_charge_key|23505|[Uu]nique/);
    assert.deepEqual(await catalog(), FULL, "a volta recusada não deixa nada pela metade");

    // (d) sem segunda quitação e com recibos já gravados: volta, reaplica e resiste a todo prefixo quebrado.
    await apply([
      `ALTER TABLE ${LINES} DISABLE TRIGGER impound_manual_settlement_lines_block_mutation`,
      `DELETE FROM ${LINES} WHERE settlement_id = '${second.id}'::uuid`,
      `ALTER TABLE ${LINES} ENABLE TRIGGER impound_manual_settlement_lines_block_mutation`,
    ]);
    const receipts = await rows(`SELECT count(*)::int AS n FROM impound_manual_settlements`);
    await apply(rollbackStatements());
    assert.deepEqual(await catalog(), PREVIOUS, "a volta devolve o índice antigo");
    await assert.rejects(line(c, third.id, c.chargeId), /charge_key|23505|[Uu]nique/, "e a unicidade antiga vale de novo");
    const statements = bodyStatements();
    for (let k = 1; k <= statements.length; k += 1) {
      await assert.rejects(apply([...statements.slice(0, k), `SELECT * FROM m03_08a_prefix_failure_${k}`]), `prefixo ${k}`);
      assert.deepEqual(await catalog(), PREVIOUS, `prefixo ${k} não deixa resíduo`);
    }
    await apply(statements);
    assert.deepEqual(await catalog(), FULL, "o corpo reaplica com recibos gravados");
    assert.deepEqual(await rows(`SELECT count(*)::int AS n FROM impound_manual_settlements`), receipts, "nenhum recibo se perdeu");

    // (f) contagem zero: prefixo quebrado não deixa resíduo; depois dela 0 entra, -1 não; com 0 gravado a volta recusa inteira.
    for (let k = 1; k <= zeroBody.length; k += 1) {
      await assert.rejects(apply([...zeroBody.slice(0, k), `SELECT * FROM m03_08b_prefix_failure_${k}`]), `prefixo ${k}`);
      assert.deepEqual(await catalog(), FULL, `prefixo ${k} não deixa resíduo`);
    }
    const z = await seedChain("zero");
    const zeroAct = await act(z, z.chargeId);
    await assert.rejects(reversal(z, zeroAct, { count: 0 }), /impound_settlement_reversals_count_chk/, "antes, 0 é recusado");
    await apply(zeroBody);
    assert.deepEqual(await catalog(), ZERO);
    await assert.rejects(reversal(z, zeroAct, { count: -1 }), /impound_settlement_reversals_count_chk/);
    await reversal(z, zeroAct, { count: 0 });
    await assert.rejects(apply(zeroRollback), /impound_settlement_reversals_count_chk/, "com 0 gravado, a volta recusa");
    assert.deepEqual(await catalog(), ZERO, "a volta recusada não deixa nada pela metade");
  });
}
