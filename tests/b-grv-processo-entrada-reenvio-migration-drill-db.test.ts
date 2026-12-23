import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-GRV-PROCESSO-ENTRADA-REENVIO (F1) — T-10: a migração da chave da abertura só acrescenta (duas colunas vazias, a regra e o
// índice único parcial), qualquer prefixo com falha não deixa resto, e a volta escrita no cabeçalho desfaz e permite reaplicar.

const MIGRATION = "prisma/migrations/20261223100000_impound_process_open_action/migration.sql";
const connectionString = process.env.DATABASE_URL;
const source = readFileSync(new URL(`../${MIGRATION}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const CHECK = 'CHECK (((open_action_id IS NULL) = (open_request_hash IS NULL)))';
const INDEX = "CREATE UNIQUE INDEX impound_processes_open_action_key ON public.impound_processes USING btree (tenant_id, open_action_id) WHERE (open_action_id IS NOT NULL)";
const COLUMNS = [
  { name: "open_action_id", type: "uuid", nullable: "YES", initial: null },
  { name: "open_request_hash", type: "character(64)", nullable: "YES", initial: null },
];

type Client = ReturnType<typeof createPrismaClient>;
type Shape = { readonly columns: unknown[]; readonly check: string | null; readonly index: string | null };
const EMPTY: Shape = { columns: [], check: null, index: null };
const FULL: Shape = { columns: COLUMNS, check: CHECK, index: INDEX };

function statements(sql: string): string[] {
  return sql.split(/;\s*(?:\n|$)/).map((item) => item.trim()).filter(Boolean);
}
const code = source.split("\n").filter((line) => line.trim() && !line.trim().startsWith("--")).join("\n");
const forward = statements(code).filter((item) => !/^(BEGIN|COMMIT)$/i.test(item));
const rollback = statements(source.split("\n").filter((line) => /^--\s{3}\S/.test(line)).map((line) => line.replace(/^--\s+/, "")).join("\n"));

async function shape(client: Client): Promise<Shape> {
  const columns = await client.$queryRawUnsafe<unknown[]>(`
    SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type, CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS nullable, pg_get_expr(d.adbin, d.adrelid) AS initial
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = 'public.impound_processes'::regclass AND a.attname LIKE 'open\\_%' AND NOT a.attisdropped ORDER BY a.attname`);
  const [row] = await client.$queryRawUnsafe<Array<{ check: string | null; index: string | null }>>(`
    SELECT (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'impound_processes_open_action_pair_check') AS check,
           (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'impound_processes_open_action_key') AS index`);
  return { columns, check: row!.check, index: row!.index };
}

test("T-10 estático: BEGIN/COMMIT nas pontas, trava com prazo, só acréscimos", () => {
  assert.match(code, /^BEGIN;\nSET LOCAL lock_timeout = '10s';/);
  assert.match(code, /COMMIT;$/);
  assert.equal(forward.length, 4);
  assert.doesNotMatch(code, /\bDROP\b|\bUPDATE\b|\bDELETE\b|\bTRUNCATE\b|\bALTER COLUMN\b|\bDEFAULT\b/i);
});

if (!connectionString) {
  test("T-10 no PostgreSQL requer DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: Client | undefined;
  let db: Client | undefined;
  let databaseName = "";
  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-10 na base migrada: definições pelo texto inteiro", async () => {
    admin ??= createPrismaClient(connectionString);
    assert.deepEqual(await shape(admin), FULL);
  });

  test("T-10 drill: a migração só acrescenta, reverte por prefixo e volta", async () => {
    admin ??= createPrismaClient(connectionString);
    const url = new URL(connectionString);
    databaseName = `${decodeURIComponent(url.pathname.slice(1)) || "postgres"}_reenvio_${randomUUID().slice(0, 8)}`;
    assert.match(databaseName, /^[a-z0-9_-]{1,63}$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    url.pathname = `/${databaseName}`;
    const client = (db = createPrismaClient(url.toString()));
    const [tenant, otherTenant, key] = [randomUUID(), randomUUID(), randomUUID()];
    await client.$executeRawUnsafe('CREATE TABLE "impound_processes" ("id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "vehicle_plate" TEXT)');
    // Linhas antigas, com placa repetida: a migração não as toca nem se recusa por elas.
    await client.$executeRawUnsafe(`INSERT INTO "impound_processes" ("tenant_id", "vehicle_plate") VALUES ('${tenant}', 'ABC1D23'), ('${tenant}', 'ABC1D23')`);
    const old = () => client.$queryRawUnsafe('SELECT "id"::text, "tenant_id"::text, "vehicle_plate" FROM "impound_processes" ORDER BY "id"');
    const before = await old();
    assert.deepEqual(await shape(client), EMPTY);

    for (let prefix = 1; prefix <= forward.length; prefix += 1) {
      await assert.rejects(client.$transaction([...forward.slice(0, prefix).map((item) => client.$executeRawUnsafe(item)), client.$executeRawUnsafe(`SELECT * FROM falha_do_prefixo_${prefix}`)]));
      assert.deepEqual(await shape(client), EMPTY, `prefixo ${prefix}: nada aplicado pela metade`);
    }
    const apply = (items: readonly string[]) => client.$transaction(items.map((item) => client.$executeRawUnsafe(item)));
    await apply(forward);
    assert.deepEqual([await shape(client), await old()], [FULL, before], "cria tudo e não muda linha antiga");

    const hash = "a".repeat(64);
    const insert = (tenantId: string, actionId: string | null, requestHash: string | null) =>
      client.$executeRawUnsafe(`INSERT INTO "impound_processes" ("tenant_id", "open_action_id", "open_request_hash") VALUES ($1::uuid, $2::uuid, $3)`, tenantId, actionId, requestHash);
    await insert(tenant, key, hash);
    await assert.rejects(insert(tenant, key, hash), /impound_processes_open_action_key|Unique constraint/, "a mesma chave na mesma organização");
    await insert(otherTenant, key, hash);
    await assert.rejects(insert(tenant, randomUUID(), null), /impound_processes_open_action_pair_check/, "chave sem impressão");
    await assert.rejects(insert(tenant, null, hash), /impound_processes_open_action_pair_check/, "impressão sem chave");

    assert.equal(rollback.length, 3, "a volta está escrita no cabeçalho");
    await apply(rollback);
    assert.deepEqual(await shape(client), EMPTY, "a volta desfaz");
    await apply(forward);
    assert.deepEqual(await shape(client), FULL, "e reaplica");
  });
}
