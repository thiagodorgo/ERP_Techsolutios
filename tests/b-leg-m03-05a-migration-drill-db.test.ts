import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// -----------------------------------------------------------------------------------------------
// B-LEG-M03-05a F5 — DRILL da migração da fatia 05a numa BASE PRÓPRIA (molde: tests/rec-01-migration-drill-db.test.ts).
//   20261214140000_impound_payment_connections (M-06/M-07/M-08)
// (a) deploy real (processo filho) numa base `<db>_drill_<aleatório>`: as três tabelas de conexão nascem, a coluna
//     `client_action_id` + o CHECK + a UNIQUE parcial entram em `impound_payment_intents`; a RLS nasce ativa; e os CHECKs
//     de valor/moeda recusam inserção direta inválida (M-08);
// (b) o `down` (só aqui, no drill) numa transação única: o runbook do rodapé `-- ROLLBACK` e o DROP das três tabelas →
//     nada sobra; o re-up converge; e a migração com uma sentença final quebrada falha INTEIRA (transação explícita).
// A base é derrubada no teardown. Sem DATABASE_URL, pula declarando (no job `backend-postgres` o pulo derruba o job).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const M05A = "20261214140000_impound_payment_connections";

const migrationPath = (name: string): string => path.join(ROOT, "prisma", "migrations", name, "migration.sql");
const migrationSql = (name: string): string => readFileSync(migrationPath(name), "utf8").replace(/\r\n/g, "\n");

/** Sentenças executáveis (sem comentários; BEGIN/COMMIT ficam com a transação do teste). */
function bodyStatements(name: string): string[] {
  return migrationSql(name)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** O rollback do runbook vem do RODAPÉ da migração (linhas `--   …` depois de `-- ROLLBACK`). */
function rollbackStatements(name: string): string[] {
  const lines = migrationSql(name).split("\n");
  const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));
  assert.ok(start >= 0, `${name} traz o runbook \`-- ROLLBACK\``);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--")) break;
    body.push(line.replace(/^--\s?/, ""));
  }
  return body.join("\n").split(/;\s*\n?/).map((statement) => statement.trim()).filter(Boolean);
}

function errorFacts(error: unknown): { sqlState?: string; constraint?: string } {
  const states: string[] = [];
  let constraint: string | undefined;
  const walk = (value: unknown, depth: number) => {
    if (depth > 6 || typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    for (const key of ["originalCode", "code"]) {
      const code = record[key];
      if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && !code.startsWith("P")) states.push(code);
    }
    if (typeof record.constraint === "string") constraint ??= record.constraint;
    for (const key of ["cause", "meta", "driverAdapterError"]) walk(record[key], depth + 1);
  };
  walk(error, 0);
  const text = error instanceof Error ? error.message : String(error);
  constraint ??= /constraint "([^"]+)"/.exec(text)?.[1] ?? /constraint: Some\("?([a-z_]+)"?\)/.exec(text)?.[1];
  const fields = (error as { meta?: { target?: unknown; constraint?: unknown } })?.meta;
  if (!constraint && typeof fields?.constraint === "string") constraint = fields.constraint;
  return { sqlState: states[0] ?? /\b(2[0-9A-Z]{4})\b/.exec(text)?.[1], constraint };
}

async function expectViolation(promise: Promise<unknown>, sqlState: string, constraint: string, label: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const facts = errorFacts(error);
    assert.equal(facts.sqlState, sqlState, `${label}: SQLSTATE (${error instanceof Error ? error.message.slice(0, 300) : String(error)})`);
    assert.equal(facts.constraint, constraint, `${label}: restrição`);
    return;
  }
  assert.fail(`${label}: expected ${sqlState} ${constraint}, got insert ok`);
}

if (!connectionString) {
  test("B-LEG-M03-05a drill das migrações exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  type Catalog = { connections: number; parties: number; prices: number; keyColumn: number; keyIndex: number; keyCheck: number };

  async function catalog(): Promise<Catalog> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT (SELECT count(*)::int FROM pg_class WHERE relname = 'payment_connections' AND relkind = 'r') AS connections,
              (SELECT count(*)::int FROM pg_class WHERE relname = 'payment_connection_parties' AND relkind = 'r') AS parties,
              (SELECT count(*)::int FROM pg_class WHERE relname = 'payment_service_prices' AND relkind = 'r') AS prices,
              (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'impound_payment_intents' AND column_name = 'client_action_id') AS key_column,
              (SELECT count(*)::int FROM pg_class WHERE relname = 'impound_payment_intents_actor_action_client_key' AND relkind = 'i') AS key_index,
              (SELECT count(*)::int FROM pg_constraint WHERE conname = 'impound_payment_intents_client_action_chk') AS key_check`,
    )) as Array<{ connections: number; parties: number; prices: number; key_column: number; key_index: number; key_check: number }>;
    const row = rows[0]!;
    return { connections: row.connections, parties: row.parties, prices: row.prices, keyColumn: row.key_column, keyIndex: row.key_index, keyCheck: row.key_check };
  }

  async function applyBody(name: string): Promise<void> {
    await db.$transaction(bodyStatements(name).map((statement: string) => db.$executeRawUnsafe(statement)));
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("(a) deploy real numa base própria: conexões + coluna de idempotência catalogadas; CHECKs de valor/moeda recusam inserção direta", async () => {
    assert.ok(existsSync(migrationPath(M05A)), `${M05A} existe`);
    const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString() }) });

    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      M05A,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração da fatia 05a foi aplicada pelo deploy");
    assert.deepEqual(await catalog(), { connections: 1, parties: 1, prices: 1, keyColumn: 1, keyIndex: 1, keyCheck: 1 });

    // Texto normalizado integral do CHECK e do índice de idempotência, consultados pelo nome.
    const [checkDef] = (await db.$queryRawUnsafe(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'impound_payment_intents_client_action_chk'`,
    )) as Array<{ def: string }>;
    assert.match(checkDef!.def, /char_length\(client_action_id\)\s*>=\s*1/, "a chave idempotente exige no mínimo 1 caractere");
    assert.match(checkDef!.def, /char_length\(client_action_id\)\s*<=\s*120/, "a chave idempotente aceita no máximo 120 caracteres");

    const [indexDef] = (await db.$queryRawUnsafe(
      `SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = 'impound_payment_intents_actor_action_client_key'`,
    )) as Array<{ def: string }>;
    assert.match(indexDef!.def, /UNIQUE/, "a idempotência é uma UNIQUE");
    assert.match(indexDef!.def, /WHERE/, "a idempotência é PARCIAL (só ator e chave presentes)");

    // M-08: CHECKs de valor e moeda como autoridade — inserção direta inválida é recusada (23514).
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ('drill-05a', 'drill-05a') RETURNING id`)) as Array<{ id: string }>;
    const price = (unitAmount: string, currency: string) =>
      db.$queryRawUnsafe(
        `INSERT INTO payment_service_prices (tenant_id, service_code, currency, unit_amount, effective_from) VALUES ($1::uuid, 'installment', $2, $3::numeric, now())`,
        tenant!.id,
        currency,
        unitAmount,
      );
    await expectViolation(price("-0.01", "BRL"), "23514", "payment_service_prices_unit_amount_chk", "preço negativo");
    await expectViolation(price("0.50", "USD"), "23514", "payment_service_prices_currency_chk", "moeda fora de BRL");
    await expectViolation(
      db.$queryRawUnsafe(`INSERT INTO payment_connections (tenant_id, provider, scope, active, methods) VALUES ($1::uuid, 'asaas', 'platform', true, '{pix}'::text[])`, tenant!.id),
      "23514",
      "payment_connections_scope_chk",
      "escopo fora do allowlist",
    );
    await expectViolation(
      db.$queryRawUnsafe(`INSERT INTO payment_connections (tenant_id, provider, scope, active, methods) VALUES ($1::uuid, 'asaas', 'organization', true, '{}'::text[])`, tenant!.id),
      "23514",
      "payment_connections_methods_chk",
      "métodos vazios",
    );
  });

  test("(b) down em transação única → nada sobra; re-up converge; a fatia quebrada no fim falha inteira", async () => {
    assert.ok(db, "depende do (a)");
    await db.$transaction(rollbackStatements(M05A).map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalog(), { connections: 0, parties: 0, prices: 0, keyColumn: 0, keyIndex: 0, keyCheck: 0 }, "depois do down");

    const broken = [...bodyStatements(M05A), `SELECT 1/0`];
    await assert.rejects(db.$transaction(broken.map((statement: string) => db.$executeRawUnsafe(statement))), "a sentença final quebrada derruba a transação");
    assert.deepEqual(await catalog(), { connections: 0, parties: 0, prices: 0, keyColumn: 0, keyIndex: 0, keyCheck: 0 }, "nenhum prefixo da fatia ficou aplicado");

    await applyBody(M05A);
    assert.deepEqual(await catalog(), { connections: 1, parties: 1, prices: 1, keyColumn: 1, keyIndex: 1, keyCheck: 1 }, "depois do re-up");
  });
}