// B-J4 (etapa A) — ensaio da migração `20261224110000_b_j4_baixa_agrupada_caixa`, em base própria:
//   [subida]  a cadeia inteira sobe; RLS ENABLE + FORCE e política nas três tabelas novas; índices e checks com a forma exata;
//   [carga]   T-J4-12: cada pátio com conta de recebimento vira UM vínculo, na organização dele, mesmo rodando com papel que
//             não contorna o RLS (sem trocar a organização a cada volta, a carga leria zero linhas em silêncio);
//             lançamento e título antigos continuam sem pátio;
//   [volta]   o roteiro escrito no fim do arquivo desfaz tudo e a migração sobe de novo;
//   [prefixo] falha em qualquer sentença não deixa nada criado.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL?.trim();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261224110000_b_j4_baixa_agrupada_caixa";
const TABLES = ["financial_account_yards", "financial_cash_sessions", "financial_settlement_batches"];
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

/** Sentenças do corpo, sem BEGIN/COMMIT; o bloco DO $j4backfill$ é uma sentença só. */
function statements(): string[] {
  const body = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const [head, block, tail] = body.split(/(DO \$j4backfill\$[\s\S]*?END \$j4backfill\$);/);
  assert.ok(block && tail !== undefined, "o bloco da carga mudou de forma");
  const plain = (text: string) =>
    text.split(/;\s*(?:\n|$)/).map((part) => part.trim()).filter((part) => part && !/^(BEGIN|COMMIT)$/.test(part));
  return [...plain(head!), block, ...plain(tail)];
}
function rollback(): string[] {
  const text = sql.slice(sql.indexOf("-- VOLTA ATRÁS"));
  return text
    .split("\n")
    .filter((line) => /^--   (ALTER|DROP|DELETE)/.test(line))
    .map((line) => line.replace(/^--   /, "").replace(/;$/, ""));
}

test("[forma] BEGIN/COMMIT, só acréscimo, e nenhuma linha antiga recebe pátio", () => {
  const lines = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.deepEqual([lines[0], lines.at(-1)], ["BEGIN;", "COMMIT;"]);
  const body = statements().join(";\n");
  assert.doesNotMatch(body, /\bDROP\b|(?<!ON )\bUPDATE\b|\bDELETE\s+FROM\b|\bTRUNCATE\b|ALTER COLUMN|\bNO FORCE\b/);
  assert.equal(rollback().length, 7);
});

if (!connectionString) {
  test("ensaio da migração do B-J4", { skip: "Defina DATABASE_URL e permita CREATE DATABASE." });
} else {
  type Db = ReturnType<typeof createPrismaClient>;
  const admin: Db = createPrismaClient(connectionString);
  const base = decodeURIComponent(new URL(connectionString).pathname.slice(1)) || "postgres";
  const database = `${base}_j4_${randomUUID().slice(0, 8)}`.slice(0, 63);
  const target = new URL(connectionString);
  target.pathname = `/${database}`;
  let db: Db;

  before(async () => {
    assert.match(database, /^[a-z0-9_-]+$/i);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE template0`);
    const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    db = createPrismaClient(target.toString());
  });
  after(async () => {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  });

  const q = <T = Record<string, unknown>>(text: string, ...values: unknown[]) => db.$queryRawUnsafe<T[]>(text, ...values);
  const run = (list: readonly string[]) =>
    db.$transaction(
      async (tx) => {
        for (const statement of list) await tx.$executeRawUnsafe(statement);
      },
      { timeout: 60_000 },
    );
  /** Tudo que a migração cria, por nome. */
  const created = async () => {
    const [row] = await q<{ names: string[] }>(
      `SELECT coalesce(array_agg(x ORDER BY x), '{}') AS names FROM (
         SELECT 'tabela ' || relname::text AS x FROM pg_class WHERE relkind = 'r' AND relname = ANY($1::text[])
         UNION ALL
         SELECT 'coluna ' || table_name || '.' || column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name IN ('financial_entries', 'financial_titles', 'cheques')
            AND column_name IN ('yard_id', 'settlement_batch_id', 'cash_session_id')
       ) s`,
      TABLES,
    );
    return row!.names;
  };

  test("[subida] RLS forçado, política e índices com a forma exata", async () => {
    assert.equal((await created()).length, 9);
    const rls = await q("SELECT relname::text AS t, relrowsecurity AS e, relforcerowsecurity AS f FROM pg_class WHERE relname = ANY($1::text[]) ORDER BY 1", TABLES);
    assert.deepEqual(rls, TABLES.map((t) => ({ t, e: true, f: true })));
    const policies = await q<{ t: string; same: boolean }>(
      "SELECT tablename::text AS t, qual = with_check AND qual LIKE '%app.current_tenant_id%' AS same FROM pg_policies WHERE tablename = ANY($1::text[]) ORDER BY 1",
      TABLES,
    );
    assert.deepEqual(policies, TABLES.map((t) => ({ t, same: true })));
    const [index] = await q<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE indexname = 'financial_account_yards_tenant_account_yard_key'");
    assert.equal(
      index!.indexdef,
      "CREATE UNIQUE INDEX financial_account_yards_tenant_account_yard_key ON public.financial_account_yards USING btree (tenant_id, account_id, yard_id)",
    );
  });

  test("[checks] caixa fechado exige conta certa e justificativa; lote só em direção e situação conhecidas", async () => {
    const definitions = await q<{ n: string }>("SELECT conname::text AS n FROM pg_constraint WHERE contype = 'c' AND conrelid = 'financial_cash_sessions'::regclass ORDER BY 1");
    assert.deepEqual(definitions.map((row) => row.n), [
      "financial_cash_sessions_close_shape_check",
      "financial_cash_sessions_opening_check",
      "financial_cash_sessions_review_all_or_none",
      "financial_cash_sessions_status_check",
    ]);
  });

  test("T-J4-12 [volta] [carga] desce, sobe de novo e cria um vínculo por pátio com conta", async () => {
    // B-CAIXA-SAIDAS nasce depois e depende do caixa: na base descartável, a mais nova desce primeiro.
    await run([
      `ALTER TABLE financial_entries DROP COLUMN cash_out_request_id`,
      `DROP TABLE cash_out_requests`,
      ...rollback(),
    ]);
    assert.deepEqual(await created(), [], "a volta não desfez tudo");

    const seeded: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const slug = `j4-${randomUUID()}`;
      const [tenant] = await q<{ id: string }>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text", slug);
      const account = async () =>
        (await q<{ id: string }>("INSERT INTO financial_accounts (tenant_id, name, kind, currency) VALUES ($1::uuid, $2, 'cash', 'BRL') RETURNING id::text", tenant!.id, randomUUID()))[0]!.id;
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenant!.id);
      const yard = async (accountId: string | null) =>
        (await q<{ id: string }>("INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $4::uuid, $2, 'x', $3::uuid) RETURNING id::text", tenant!.id, randomUUID(), accountId, branchId))[0]!.id;
      const [shared, own] = [await account(), await account()];
      for (const accountId of [shared, shared, own]) seeded.push([tenant!.id, accountId, await yard(accountId)].join("|"));
      await yard(null);
      await db.$executeRawUnsafe(
        "INSERT INTO financial_entries (tenant_id, account_id, direction, amount, currency, payment_method, occurred_at, competencia) VALUES ($1::uuid, $2::uuid, 'in', 10, 'BRL', 'cash', now(), '2026-12')",
        tenant!.id,
        shared,
      );
    }

    // [prefixo] nesta base já descida: cada prefixo seguido de uma falha não deixa nada.
    const all = statements();
    for (let count = 1; count <= all.length; count += 1) {
      await assert.rejects(run([...all.slice(0, count), "SELECT 1/0"]));
    }
    assert.deepEqual(await created(), [], "um prefixo quebrado deixou objeto criado");

    // Aqui a dona costuma ser superusuária e contornaria o RLS: a carga é repetida sozinha, por um papel que não contorna.
    await run(all);
    await db.$executeRawUnsafe("DELETE FROM financial_account_yards");
    const role = await createEphemeralRole(db, target.toString());
    try {
      await role.client.$executeRawUnsafe(all.find((statement) => statement.startsWith("DO $j4backfill$"))!);
    } finally {
      await role.drop();
    }
    const links = await q<{ k: string }>("SELECT concat_ws('|', tenant_id, account_id, yard_id) AS k FROM financial_account_yards ORDER BY 1");
    assert.deepEqual(links.map((row) => row.k), [...seeded].sort());
    const [old] = await q<{ total: number; stamped: number }>("SELECT count(*)::int AS total, count(yard_id)::int AS stamped FROM financial_entries");
    assert.deepEqual(old, { total: 2, stamped: 0 }, "lançamento antigo continua sem pátio");
    assert.equal((await created()).length, 9);
  });
}
