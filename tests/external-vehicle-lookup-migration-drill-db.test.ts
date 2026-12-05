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
// B-LEG-M01-13a1 §8.2 — drill da migração 20261205120000_external_vehicle_lookup em banco próprio
// (CREATE DATABASE + prisma migrate deploy; molde de
// tests/external-lookup-application-migration-drill-db.test.ts). Prende (A1.15):
//   [D1] os 3 CHECK e o índice único parcial por NOME e TEXTO INTEIRO normalizado;
//   [D2] BEGIN/COMMIT; sobe → volta → sobe; todo prefixo falho reverte; linhas antigas sobrevivem
//        com lookup_kind='OWNER';
//   [D3] os CHECK recusam (23514): tipo desconhecido; vehicle_application/vehicle_result em linha
//        OWNER; vehicle_application/vehicle_result em linha não FOUND;
//   [D4] RLS inalterado nas duas tabelas: relrowsecurity, relforcerowsecurity e o texto da política.
// Regra G6: o nome do diretório da migração aparece literalmente neste arquivo (const MIGRATION).
// Textos esperados MEDIDOS no Postgres 16 (mesma imagem do CI) com pg_get_constraintdef,
// pg_get_indexdef e pg_policies — comparação de texto inteiro normalizado, nunca some(regex).
// Dados só sintéticos.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205120000_external_vehicle_lookup";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const EXPECTED_CONSTRAINTS: Readonly<Record<string, string>> = {
  external_lookup_calls_lookup_kind_chk:
    "CHECK ((lookup_kind = ANY (ARRAY['OWNER'::text, 'VEHICLE'::text])))",
  external_lookup_calls_vehicle_application_chk:
    "CHECK (((vehicle_application IS NULL) OR ((lookup_kind = 'VEHICLE'::text) AND (status = 'FOUND'::text) AND (vehicle_application = ANY (ARRAY['FILLED'::text, 'NO_EMPTY_FIELD'::text, 'NOT_APPLIED'::text])))))",
  external_lookup_calls_vehicle_result_chk:
    "CHECK (((vehicle_result IS NULL) OR ((lookup_kind = 'VEHICLE'::text) AND (status = 'FOUND'::text) AND (jsonb_typeof(vehicle_result) = 'object'::text))))",
};
const EXPECTED_INDEXDEF =
  "CREATE UNIQUE INDEX external_lookup_reservations_client_action_key ON public.external_lookup_reservations USING btree (tenant_id, user_id, client_action_id) WHERE (client_action_id IS NOT NULL)";
const EXPECTED_POLICY =
  "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";

const normalize = (value: string) => value.replace(/\s+/g, " ").trim();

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

test(`B-LEG-M01-13a1 A1.15 G1: a migração ${MIGRATION} tem BEGIN/COMMIT, corpo aditivo de 4 passos e volta escrita`, () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 4, "ALTER calls (3 colunas) · ALTER calls (3 CHECK) · ALTER reservations (client_action_id) · CREATE UNIQUE INDEX");
  assert.equal(downStatements().length, 3, "a volta está escrita no cabeçalho, só com objetos deste bloco");
  assert.ok(sql.includes('"external_lookup_reservations_client_action_key"'), "índice com o nome do plano (M16)");
  assert.equal(executable.some((line) => /CREATE TABLE/i.test(line)), false, "sem tabela nova (§4)");
  assert.equal(executable.some((line) => /^\s*(UPDATE|DELETE)\b/i.test(line)), false, "sem UPDATE/DELETE de dado");
  assert.equal(executable.some((line) => /CONCURRENTLY/i.test(line)), false, "sem DDL não transacional");
  // Os CHECK novos não citam colunas da irmã que os drills dela derrubam na volta (§4).
  const checks = sql.slice(sql.indexOf("ADD CONSTRAINT"), sql.indexOf('ADD COLUMN "client_action_id"'));
  for (const proibida of ["application", "party_id", "contacts_added", "reservation_id"]) {
    const foraDoContexto = checks.replace(/vehicle_application/g, "").replace(/reservation/g, "");
    assert.equal(new RegExp(`"${proibida}"`).test(foraDoContexto), false, `os CHECK não citam a coluna da irmã: ${proibida}`);
  }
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

type Db = ReturnType<typeof createPrismaClient>;

/** O que o bloco cria: 3 colunas em chamadas, 1 em reservas, 3 CHECK e o índice único parcial. */
const FULL = 8;
async function objectState(db: Db): Promise<number> {
  const [row] = await db.$queryRawUnsafe<Array<{ n: number }>>(`
    SELECT (
      (SELECT count(*) FROM information_schema.columns WHERE table_name = 'external_lookup_calls' AND column_name IN ('lookup_kind','vehicle_application','vehicle_result'))
      + (SELECT count(*) FROM information_schema.columns WHERE table_name = 'external_lookup_reservations' AND column_name = 'client_action_id')
      + (SELECT count(*) FROM pg_indexes WHERE indexname = 'external_lookup_reservations_client_action_key')
      + (SELECT count(*) FROM pg_constraint WHERE conname IN (
          'external_lookup_calls_lookup_kind_chk', 'external_lookup_calls_vehicle_application_chk', 'external_lookup_calls_vehicle_result_chk'))
    )::int AS n`);
  return row!.n;
}

async function seedTenantUserProcess(db: Db, tag: string): Promise<{ tenantId: string; userId: string; processId: string }> {
  const slug = `ext-veh-${tag}-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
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

async function insertReservation(db: Db, tenantId: string, userId: string, processId: string, status = "RESERVED"): Promise<string> {
  const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO external_lookup_reservations (tenant_id, user_id, process_id, usage_date, status)
     VALUES ($1::uuid, $2::uuid, $3::uuid, '2026-12-04', $4) RETURNING id::text`, tenantId, userId, processId, status);
  return row!.id;
}

type CallRow = {
  tenantId: string;
  userId: string;
  processId: string;
  status: "FOUND" | "NOT_FOUND" | "FAILED";
  reservationId: string;
  lookupKind?: string;
  vehicleApplication?: string | null;
  vehicleResult?: string | null;
  failureReason?: string | null;
  application?: string | null;
};

async function insertCall(db: Db, row: CallRow): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO external_lookup_calls (tenant_id, user_id, process_id, source, status, unit_cost, currency, reservation_id, failure_reason, lookup_kind, vehicle_application, vehicle_result, application)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'dublê', $4, '2.75', 'BRL', $5::uuid, $6, $7, $8, $9::jsonb, $10)`,
    row.tenantId, row.userId, row.processId, row.status, row.reservationId,
    row.failureReason ?? null, row.lookupKind ?? null, row.vehicleApplication ?? null, row.vehicleResult ?? null, row.application ?? null);
}

if (!connectionString) {
  test(`B-LEG-M01-13a1 A1.15 · drill da migração ${MIGRATION} exige DATABASE_URL e CREATE DATABASE`, {
    skip: "Defina DATABASE_URL para executar (no CI roda no job backend-postgres).",
  });
} else {
  let admin: Db | undefined;
  let db: Db | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("[D1] CHECK e índice único parcial conferidos por NOME e TEXTO INTEIRO normalizado (A1.15)", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_vehmig_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });
    db = createPrismaClient(drillUrl);
    const conn = db;
    assert.equal(await objectState(conn), FULL, "depois do deploy, tudo o que o bloco cria");

    const constraints = await conn.$queryRawUnsafe<Array<{ conname: string; def: string; table: string; contype: string }>>(
      `SELECT c.conname, pg_get_constraintdef(c.oid) AS def, r.relname AS table, c.contype::text AS contype
       FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
       WHERE c.conname = ANY($1::text[]) ORDER BY c.conname`,
      [Object.keys(EXPECTED_CONSTRAINTS)]);
    assert.equal(constraints.length, 3, "os 3 CHECK existem, cada um com o nome do plano");
    for (const constraint of constraints) {
      assert.equal(constraint.contype, "c");
      assert.equal(constraint.table, "external_lookup_calls");
      assert.equal(normalize(constraint.def), normalize(EXPECTED_CONSTRAINTS[constraint.conname]!), `texto inteiro do CHECK ${constraint.conname}`);
    }

    const [index] = await conn.$queryRawUnsafe<Array<{ def: string; unique: boolean }>>(
      `SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisunique AS unique
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname = 'external_lookup_reservations_client_action_key'`);
    assert.ok(index, "o índice parcial existe com o nome do plano");
    assert.equal(index.unique, true, "o índice é ÚNICO (M16)");
    assert.equal(normalize(index.def), normalize(EXPECTED_INDEXDEF), "texto inteiro do indexdef, inclusive o predicado parcial");
  });

  test("[D2] BEGIN/COMMIT; sobe → volta → sobe; todo prefixo falho reverte; linhas antigas sobrevivem com lookup_kind='OWNER' (A1.15)", async () => {
    const conn = db!;
    assert.equal(await objectState(conn), FULL);

    // volta: só o que este bloco cria é removido
    for (const statement of downStatements()) await conn.$executeRawUnsafe(statement);
    assert.equal(await objectState(conn), 0, "volta: nada do bloco sobra");

    // linhas legadas, gravadas no estado ANTERIOR ao deploy (sem as colunas deste bloco)
    const legacy = await seedTenantUserProcess(conn, "legado");
    const reservaFound = await insertReservation(conn, legacy.tenantId, legacy.userId, legacy.processId, "CONSUMED");
    const reservaNot = await insertReservation(conn, legacy.tenantId, legacy.userId, legacy.processId, "CONSUMED");
    await conn.$executeRawUnsafe(
      `INSERT INTO external_lookup_calls (tenant_id, user_id, process_id, source, status, unit_cost, currency, reservation_id, application)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'dublê', 'FOUND', '1.25', 'BRL', $4::uuid, 'OWNER_CREATED')`,
      legacy.tenantId, legacy.userId, legacy.processId, reservaFound);
    await conn.$executeRawUnsafe(
      `INSERT INTO external_lookup_calls (tenant_id, user_id, process_id, source, status, unit_cost, currency, reservation_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'dublê', 'NOT_FOUND', '1.25', 'BRL', $4::uuid)`,
      legacy.tenantId, legacy.userId, legacy.processId, reservaNot);
    await conn.$executeRawUnsafe(
      `INSERT INTO external_lookup_calls (tenant_id, user_id, process_id, source, status, unit_cost, currency, reservation_id, failure_reason)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'dublê', 'FAILED', '1.25', 'BRL', $4::uuid, 'timeout')`,
      legacy.tenantId, legacy.userId, legacy.processId, reservaFound);
    const legacyBefore = await legacyState(conn, legacy.tenantId);

    // todo prefixo falho reverte (atomicidade da migração)
    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      // a última sentença cita uma tabela que não existe: a transação inteira tem de falhar e reverter
      await assert.rejects(conn.$transaction([
        ...statements.slice(0, prefix).map((statement) => conn.$executeRawUnsafe(statement)),
        conn.$executeRawUnsafe(`SELECT * FROM external_vehicle_lookup_prefix_failure_${prefix}`),
      ]));
      assert.equal(await objectState(conn), 0, `prefixo ${prefix}: nada sobrevive ao rollback`);
    }

    // a migração inteira aplica e as linhas legadas continuam lá, com o padrão OWNER
    await conn.$transaction(statements.map((statement) => conn.$executeRawUnsafe(statement)));
    assert.equal(await objectState(conn), FULL);
    assert.deepEqual(await legacyState(conn, legacy.tenantId), legacyBefore, "linhas antigas sobrevivem");
    const [defaults] = await conn.$queryRawUnsafe<Array<{ kinds: number; applications: number; results: number; actions: number }>>(
      `SELECT count(*) FILTER (WHERE lookup_kind = 'OWNER')::int AS kinds,
              count(*) FILTER (WHERE vehicle_application IS NULL)::int AS applications,
              count(*) FILTER (WHERE vehicle_result IS NULL)::int AS results,
              (SELECT count(*)::int FROM external_lookup_reservations WHERE tenant_id = $1::uuid AND client_action_id IS NULL) AS actions
       FROM external_lookup_calls WHERE tenant_id = $1::uuid`, legacy.tenantId);
    assert.deepEqual(defaults, { kinds: 3, applications: 3, results: 3, actions: 2 }, "linhas antigas voltam com lookup_kind='OWNER' e o resto nulo");

    // up → down → up de novo, com as linhas legadas presentes
    for (const statement of downStatements()) await conn.$executeRawUnsafe(statement);
    assert.equal(await objectState(conn), 0, "segunda volta");
    await conn.$transaction(statements.map((statement) => conn.$executeRawUnsafe(statement)));
    assert.equal(await objectState(conn), FULL, "segunda subida");
    assert.deepEqual(await legacyState(conn, legacy.tenantId), legacyBefore, "nada se perde na volta e na subida");
  });

  async function legacyState(conn: Db, tenantId: string): Promise<{ calls: number; reservations: number }> {
    const [row] = await conn.$queryRawUnsafe<Array<{ calls: number; reservations: number }>>(
      `SELECT (SELECT count(*) FROM external_lookup_calls WHERE tenant_id = $1::uuid)::int AS calls,
              (SELECT count(*) FROM external_lookup_reservations WHERE tenant_id = $1::uuid)::int AS reservations`, tenantId);
    return { calls: row!.calls, reservations: row!.reservations };
  }

  test("[D3] CHECK recusam (23514): tipo desconhecido; vehicle_* em linha OWNER; vehicle_* em linha não FOUND (A1.15)", async () => {
    const conn = db!;
    const ids = await seedTenantUserProcess(conn, "d3");
    const validResult = JSON.stringify({ vehicle: { brand: "Marca Externa", model: null, color: null, year: null, chassis: null, renavam: null }, restrictions: [{ code: "RJ-1" }], observedAt: "2026-12-01T10:00:00Z", filledFields: ["vehicleBrand"] });

    // controle positivo: linha VEHICLE FOUND FILLED com objeto JSON é aceita
    await insertCall(conn, { ...ids, status: "FOUND", reservationId: await insertReservation(conn, ids.tenantId, ids.userId, ids.processId, "CONSUMED"), lookupKind: "VEHICLE", vehicleApplication: "FILLED", vehicleResult: validResult });

    // lookup_kind desconhecido
    await expectSqlState(insertCall(conn, { ...ids, status: "FOUND", reservationId: await insertReservation(conn, ids.tenantId, ids.userId, ids.processId, "CONSUMED"), lookupKind: "PLATE", vehicleApplication: "FILLED", vehicleResult: validResult }),
      "23514", "external_lookup_calls_lookup_kind_chk");

    // vehicle_application em linha OWNER
    await expectSqlState(insertCall(conn, { ...ids, status: "FOUND", reservationId: await insertReservation(conn, ids.tenantId, ids.userId, ids.processId, "CONSUMED"), lookupKind: "OWNER", vehicleApplication: "FILLED" }),
      "23514", "external_lookup_calls_vehicle_application_chk");

    // vehicle_result em linha OWNER
    await expectSqlState(insertCall(conn, { ...ids, status: "FOUND", reservationId: await insertReservation(conn, ids.tenantId, ids.userId, ids.processId, "CONSUMED"), lookupKind: "OWNER", vehicleResult: validResult }),
      "23514", "external_lookup_calls_vehicle_result_chk");

    // vehicle_application em linha VEHICLE não FOUND
    await expectSqlState(insertCall(conn, { ...ids, status: "NOT_FOUND", reservationId: await insertReservation(conn, ids.tenantId, ids.userId, ids.processId, "CONSUMED"), lookupKind: "VEHICLE", vehicleApplication: "FILLED" }),
      "23514", "external_lookup_calls_vehicle_application_chk");

    // vehicle_result em linha VEHICLE FAILED (não FOUND), ainda que objeto JSON
    await expectSqlState(insertCall(conn, { ...ids, status: "FAILED", reservationId: await insertReservation(conn, ids.tenantId, ids.userId, ids.processId, "RELEASED"), lookupKind: "VEHICLE", vehicleResult: "{}", failureReason: "timeout" }),
      "23514", "external_lookup_calls_vehicle_result_chk");

    // vehicle_result que não é objeto JSON (array) em linha VEHICLE FOUND
    await expectSqlState(insertCall(conn, { ...ids, status: "FOUND", reservationId: await insertReservation(conn, ids.tenantId, ids.userId, ids.processId, "CONSUMED"), lookupKind: "VEHICLE", vehicleApplication: "FILLED", vehicleResult: "[]" }),
      "23514", "external_lookup_calls_vehicle_result_chk");

    const [row] = await conn.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM external_lookup_calls WHERE tenant_id = $1::uuid`, ids.tenantId);
    assert.equal(row!.n, 1, "só a linha válida do controle positivo foi gravada");
  });

  test("[D4] RLS inalterado nas duas tabelas: relrowsecurity, relforcerowsecurity e texto da política (A1.15)", async () => {
    const conn = db!;
    const tables = await conn.$queryRawUnsafe<Array<{ relname: string; rowsec: boolean; forcesec: boolean }>>(
      `SELECT c.relname, c.relrowsecurity AS rowsec, c.relforcerowsecurity AS forcesec
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('external_lookup_calls', 'external_lookup_reservations') ORDER BY c.relname`);
    assert.equal(tables.length, 2);
    for (const table of tables) {
      assert.equal(table.rowsec, true, `${table.relname}: ENABLE ROW LEVEL SECURITY continua ativo (M15)`);
      assert.equal(table.forcesec, true, `${table.relname}: FORCE ROW LEVEL SECURITY continua ativo (M15)`);
    }
    const policies = await conn.$queryRawUnsafe<Array<{ tablename: string; policyname: string; qual: string | null; with_check: string | null }>>(
      `SELECT tablename, policyname, qual, with_check FROM pg_policies
       WHERE tablename IN ('external_lookup_calls', 'external_lookup_reservations') ORDER BY tablename`);
    assert.deepEqual(policies.map((policy) => policy.policyname), [
      "external_lookup_calls_tenant_isolation",
      "external_lookup_reservations_tenant_isolation",
    ], "uma política de isolamento por tabela, com o nome de origem");
    for (const policy of policies) {
      assert.equal(normalize(policy.qual ?? ""), normalize(EXPECTED_POLICY), `${policy.tablename}: texto inteiro da política USING`);
      assert.equal(normalize(policy.with_check ?? ""), normalize(EXPECTED_POLICY), `${policy.tablename}: texto inteiro da política WITH CHECK`);
    }
    assert.equal(policies[0]!.qual, policies[1]!.qual, "o texto da política é igual nas duas tabelas");
  });
}
