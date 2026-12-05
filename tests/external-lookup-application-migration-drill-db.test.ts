import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10C · A17, [D-UQ] e [D-CHK] (plano §6.4, Emenda 1 §E1.1.4 e §E1.2.4) — drill da migração
// 20261204110000_add_external_lookup_call_application em banco próprio (CREATE DATABASE + migrate deploy;
// molde de tests/external-lookup-reservations-migration-drill-db.test.ts, que este bloco NÃO toca):
//   G1 · BEGIN/COMMIT, corpo multipasso e a volta escrita no cabeçalho;
//   G2 · volta executada, linhas legadas gravadas SEM as colunas novas, todo prefixo falho reverte, a
//        migração inteira aplica e as linhas legadas continuam lá; up → down → up;
//   [D-CHK] chamada nova sem reservation_id → 23514; reserva nova sem process_id → 23514;
//   A17     application em linha FAILED → 23514;
//   [D-UQ]  duas respondidas na mesma (tenant_id, reservation_id) → 23505; FAILED + respondida e dois
//           FAILED na mesma reserva são aceitos. Mutação M24 (sem o índice) derruba o [D-UQ].
// Dados só sintéticos.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261204110000_add_external_lookup_call_application";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** As sentenças de volta escritas no cabeçalho da própria migração (linhas `--   <sentença>;`). */
function downStatements(): string[] {
  return sql.split("\n").filter((line) => /^--\s{3}\S/.test(line))
    .map((line) => line.replace(/^--\s+/, "").replace(/;\s*$/, "").trim());
}

test("B-LEG-M08-10C A17 G1: a migração tem BEGIN/COMMIT, corpo multipasso e volta escrita", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 5);
  assert.equal(downStatements().length, 3);
  assert.ok(sql.includes('"external_lookup_calls_answered_reservation_key"'), "índice com o nome do plano (M24)");
  assert.doesNotMatch(sql, /REFERENCES "external_lookup_reservations"/, "sem FK de reservation_id para reservas (§E1.7 PROIBIDO)");
});

async function expectSqlState(promise: Promise<unknown>, state: "23514" | "23505", constraint: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    const e = error as { code?: string; message?: string; meta?: { code?: string; message?: string } };
    const text = `${e.meta?.message ?? ""} ${e.message ?? ""}`;
    const word = state === "23514" ? /check constraint/i : /duplicate key|unique constraint/i;
    assert.ok(e.meta?.code === state || text.includes(state) || word.test(text), `esperava ${state}, veio ${e.meta?.code ?? e.code}: ${text.slice(0, 240)}`);
    assert.ok(text.includes(constraint), `esperava a constraint ${constraint}: ${text.slice(0, 240)}`);
    return true;
  });
}

if (!connectionString) {
  test("B-LEG-M08-10C A17 · drill da migração exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M08-10C A17 G2 + [D-CHK] + [D-UQ]: prefixo falho reverte, legado sobrevive, CHECK e índice valem para linha nova", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_app_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl);
    const conn = db;
    assert.equal(await objectState(conn), FULL, "depois do deploy, tudo o que o bloco cria");

    for (const statement of downStatements()) await conn.$executeRawUnsafe(statement);
    assert.equal(await objectState(conn), 0, "volta: nada do bloco sobra");

    // linhas legadas, gravadas sem as colunas novas (o estado de produção antes do deploy)
    const legacy = await seedLegacy(conn);
    const before = await legacyCounts(conn, legacy.tenantId);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(conn.$transaction([
        ...statements.slice(0, prefix).map((statement) => conn.$executeRawUnsafe(statement)),
        conn.$executeRawUnsafe(`SELECT * FROM external_lookup_application_prefix_failure_${prefix}`),
      ]));
      assert.equal(await objectState(conn), 0, `prefixo ${prefix}`);
    }
    await conn.$transaction(statements.map((statement) => conn.$executeRawUnsafe(statement)));
    assert.equal(await objectState(conn), FULL);
    assert.deepEqual(await legacyCounts(conn, legacy.tenantId), before, "linhas legadas continuam lá");

    const { tenantId, userId, processId } = legacy;
    // [D-CHK]
    await expectSqlState(conn.$executeRawUnsafe(
      `INSERT INTO external_lookup_reservations (tenant_id, user_id, usage_date) VALUES ($1::uuid, $2::uuid, '2026-12-04')`, tenantId, userId),
    "23514", "external_lookup_reservations_process_required_chk");
    await expectSqlState(insertCall(conn, { tenantId, userId, processId, status: "NOT_FOUND", reservationId: null }),
      "23514", "external_lookup_calls_reservation_id_required_chk");
    // A17
    const reservation = await insertReservation(conn, tenantId, userId, processId);
    await expectSqlState(insertCall(conn, { tenantId, userId, processId, status: "FAILED", reservationId: reservation, application: "NOT_APPLIED" }),
      "23514", "external_lookup_calls_application_chk");

    // [D-UQ]
    await insertCall(conn, { tenantId, userId, processId, status: "FAILED", reservationId: reservation });
    await insertCall(conn, { tenantId, userId, processId, status: "FAILED", reservationId: reservation });
    await insertCall(conn, { tenantId, userId, processId, status: "FOUND", reservationId: reservation, application: "NOT_APPLIED" });
    await expectSqlState(insertCall(conn, { tenantId, userId, processId, status: "NOT_FOUND", reservationId: reservation }),
      "23505", "external_lookup_calls_answered_reservation_key");
    await expectSqlState(insertCall(conn, { tenantId, userId, processId, status: "FOUND", reservationId: reservation, application: "OWNER_CREATED" }),
      "23505", "external_lookup_calls_answered_reservation_key");
    const [answered] = await conn.$queryRawUnsafe<Array<{ answered: number; failed: number }>>(
      `SELECT count(*) FILTER (WHERE status IN ('FOUND','NOT_FOUND'))::int AS answered, count(*) FILTER (WHERE status = 'FAILED')::int AS failed
       FROM external_lookup_calls WHERE tenant_id = $1::uuid AND reservation_id = $2::uuid`, tenantId, reservation);
    assert.deepEqual({ answered: answered!.answered, failed: answered!.failed }, { answered: 1, failed: 2 });
    // o índice é por organização: o mesmo id de reserva em outra organização não colide
    const other = await seedTenantUserProcess(conn, "outra");
    await insertCall(conn, { tenantId: other.tenantId, userId: other.userId, processId: other.processId, status: "FOUND", reservationId: reservation, application: "NOT_APPLIED" });

    // up → down → up com as linhas novas e as legadas presentes
    for (const statement of downStatements()) await conn.$executeRawUnsafe(statement);
    assert.equal(await objectState(conn), 0, "segunda volta");
    await conn.$transaction(statements.map((statement) => conn.$executeRawUnsafe(statement)));
    assert.equal(await objectState(conn), FULL, "segunda subida");
    assert.deepEqual(await legacyCounts(conn, legacy.tenantId), { calls: before.calls + 3, reservations: before.reservations + 1 }, "nada se perde na volta e na subida");
  });
}

type Db = ReturnType<typeof createPrismaClient>;

/** O que o bloco cria: 3 colunas em chamadas, 1 em reservas, o índice parcial, a FK e os 4 CHECK. */
const FULL = 10;
async function objectState(db: Db): Promise<number> {
  const [row] = await db.$queryRawUnsafe<Array<{ n: number }>>(`
    SELECT (
      (SELECT count(*) FROM information_schema.columns WHERE table_name = 'external_lookup_calls' AND column_name IN ('application','contacts_added','reservation_id'))
      + (SELECT count(*) FROM information_schema.columns WHERE table_name = 'external_lookup_reservations' AND column_name = 'process_id')
      + (SELECT count(*) FROM pg_indexes WHERE indexname = 'external_lookup_calls_answered_reservation_key')
      + (SELECT count(*) FROM pg_constraint WHERE conname IN (
          'external_lookup_reservations_tenant_id_process_id_fkey', 'external_lookup_reservations_process_required_chk',
          'external_lookup_calls_application_chk', 'external_lookup_calls_contacts_added_chk', 'external_lookup_calls_reservation_id_required_chk'))
    )::int AS n`);
  return row!.n;
}

async function seedTenantUserProcess(db: Db, tag: string): Promise<{ tenantId: string; userId: string; processId: string }> {
  const slug = `ext-app-${tag}-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug);
  const tenantId = tenant!.id;
  const email = `u-${randomUUID().slice(0, 8)}@example.invalid`;
  const [user] = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $2, 'ACTIVE') RETURNING id::text`, tenantId, email);
  const [profile] = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
  const [process] = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
     VALUES ($1::uuid, $2::uuid, NULL, 'TST0A00', 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`,
    tenantId, profile!.id, "b".repeat(64));
  return { tenantId, userId: user!.id, processId: process!.id };
}

async function seedLegacy(db: Db): Promise<{ tenantId: string; userId: string; processId: string }> {
  const ids = await seedTenantUserProcess(db, "legado");
  await db.$executeRawUnsafe(
    `INSERT INTO external_lookup_reservations (tenant_id, user_id, usage_date, status) VALUES ($1::uuid, $2::uuid, '2026-12-03', 'CONSUMED')`, ids.tenantId, ids.userId);
  for (const status of ["FOUND", "NOT_FOUND", "FAILED"]) {
    await db.$executeRawUnsafe(
      `INSERT INTO external_lookup_calls (tenant_id, user_id, process_id, source, status, unit_cost, currency, failure_reason)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'dublê', $4, 0, 'BRL', CASE WHEN $4 = 'FAILED' THEN 'timeout' END)`,
      ids.tenantId, ids.userId, ids.processId, status);
  }
  return ids;
}

async function legacyCounts(db: Db, tenantId: string): Promise<{ calls: number; reservations: number }> {
  const [row] = await db.$queryRawUnsafe<Array<{ calls: number; reservations: number }>>(
    `SELECT (SELECT count(*) FROM external_lookup_calls WHERE tenant_id = $1::uuid)::int AS calls,
            (SELECT count(*) FROM external_lookup_reservations WHERE tenant_id = $1::uuid)::int AS reservations`, tenantId);
  return { calls: row!.calls, reservations: row!.reservations };
}

async function insertReservation(db: Db, tenantId: string, userId: string, processId: string): Promise<string> {
  const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO external_lookup_reservations (tenant_id, user_id, usage_date, process_id) VALUES ($1::uuid, $2::uuid, '2026-12-04', $3::uuid) RETURNING id::text`,
    tenantId, userId, processId);
  return row!.id;
}

function insertCall(db: Db, input: { tenantId: string; userId: string; processId: string; status: "FOUND" | "NOT_FOUND" | "FAILED"; reservationId: string | null; application?: string }): Promise<number> {
  return db.$executeRawUnsafe(
    `INSERT INTO external_lookup_calls (tenant_id, user_id, process_id, source, status, unit_cost, currency, failure_reason, reservation_id, application)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'dublê', $4, 0, 'BRL', CASE WHEN $4 = 'FAILED' THEN 'timeout' END, $5::uuid, $6)`,
    input.tenantId, input.userId, input.processId, input.status, input.reservationId, input.application ?? null);
}
