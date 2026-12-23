import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — T-10: a migração do processo que fica só acrescenta (uma coluna vazia, a ligação e a
// regra "nunca ele mesmo"), qualquer prefixo com falha não deixa resto, e a volta escrita no cabeçalho desfaz e reaplica.

const MIGRATION = "prisma/migrations/20261223200000_impound_void_duplicate_of/migration.sql";
const connectionString = process.env.DATABASE_URL;
const source = readFileSync(new URL(`../${MIGRATION}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type Client = ReturnType<typeof createPrismaClient>;
type Shape = { readonly column: string | null; readonly link: string | null; readonly check: string | null };
const EMPTY: Shape = { column: null, link: null, check: null };
const FULL: Shape = {
  column: "uuid nullable",
  link: "FOREIGN KEY (tenant_id, duplicate_of_process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  check: "CHECK ((duplicate_of_process_id IS DISTINCT FROM process_id))",
};

const statements = (sql: string) => sql.split(/;\s*(?:\n|$)/).map((item) => item.trim()).filter(Boolean);
const code = source.split("\n").filter((line) => line.trim() && !line.trim().startsWith("--")).join("\n");
const forward = statements(code).filter((item) => !/^(BEGIN|COMMIT)$/i.test(item));
const rollback = statements(source.split("\n").filter((line) => /^--\s{3}\S/.test(line)).map((line) => line.replace(/^--\s+/, "")).join("\n"));

async function shape(client: Client): Promise<Shape> {
  const [row] = await client.$queryRawUnsafe<Shape[]>(`
    SELECT (SELECT format_type(atttypid, atttypmod) || CASE WHEN attnotnull THEN '' ELSE ' nullable' END FROM pg_attribute
             WHERE attrelid = 'public.impound_void_actions'::regclass AND attname = 'duplicate_of_process_id' AND NOT attisdropped) AS column,
           (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'impound_void_actions_duplicate_of_fkey') AS link,
           (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'impound_void_actions_duplicate_not_self_check') AS check`);
  return row!;
}

test("T-10 estático: BEGIN/COMMIT nas pontas, trava com prazo, só acréscimos", () => {
  assert.match(code, /^BEGIN;\nSET LOCAL lock_timeout = '10s';/);
  assert.match(code, /COMMIT;$/);
  assert.equal(forward.length, 4);
  assert.doesNotMatch(code, /\bDROP\b|\bUPDATE\s+"|\bDELETE\s+FROM\b|\bTRUNCATE\b|\bALTER COLUMN\b|\bDEFAULT\b/i);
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
    databaseName = `${decodeURIComponent(url.pathname.slice(1)) || "postgres"}_repetido_${randomUUID().slice(0, 8)}`;
    assert.match(databaseName, /^[a-z0-9_-]{1,63}$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    url.pathname = `/${databaseName}`;
    const client = (db = createPrismaClient(url.toString()));
    const run = (sql: string) => client.$executeRawUnsafe(sql);
    const [tenant, other, kept, voided, foreign] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
    await run('CREATE TABLE "impound_processes" ("tenant_id" UUID NOT NULL, "id" UUID NOT NULL, UNIQUE ("tenant_id", "id"))');
    await run('CREATE TABLE "impound_void_actions" ("id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "process_id" UUID NOT NULL, "reason" TEXT)');
    await run(`INSERT INTO "impound_processes" VALUES ('${tenant}', '${kept}'), ('${tenant}', '${voided}'), ('${other}', '${foreign}')`);
    await run(`INSERT INTO "impound_void_actions" ("tenant_id", "process_id", "reason") VALUES ('${tenant}', '${voided}', 'Anulação antiga')`);
    const old = () => client.$queryRawUnsafe('SELECT "id"::text, "tenant_id"::text, "process_id"::text, "reason" FROM "impound_void_actions" ORDER BY "id"');
    const before = await old();
    assert.deepEqual(await shape(client), EMPTY);

    for (let prefix = 1; prefix <= forward.length; prefix += 1) {
      await assert.rejects(client.$transaction([...forward.slice(0, prefix).map((item) => client.$executeRawUnsafe(item)), client.$executeRawUnsafe(`SELECT * FROM falha_do_prefixo_${prefix}`)]));
      assert.deepEqual(await shape(client), EMPTY, `prefixo ${prefix}: nada aplicado pela metade`);
    }
    const apply = (items: readonly string[]) => client.$transaction(items.map((item) => client.$executeRawUnsafe(item)));
    await apply(forward);
    assert.deepEqual([await shape(client), await old()], [FULL, before], "cria tudo e não muda linha antiga");

    const insert = (original: string) => run(`INSERT INTO "impound_void_actions" ("tenant_id", "process_id", "duplicate_of_process_id") VALUES ('${tenant}', '${voided}', '${original}')`);
    await insert(kept);
    await assert.rejects(insert(voided), /impound_void_actions_duplicate_not_self_check/, "nunca ele mesmo");
    await assert.rejects(insert(foreign), /impound_void_actions_duplicate_of_fkey|Foreign key/i, "nunca de outra organização");
    await assert.rejects(run(`DELETE FROM "impound_processes" WHERE "id" = '${kept}'`), /impound_void_actions_duplicate_of_fkey|Foreign key/i, "o que ficou não some");

    assert.equal(rollback.length, 3, "a volta está escrita no cabeçalho");
    await apply(rollback);
    assert.deepEqual(await shape(client), EMPTY, "a volta desfaz");
    await apply(forward);
    assert.deepEqual(await shape(client), FULL, "e reaplica");
  });
}
