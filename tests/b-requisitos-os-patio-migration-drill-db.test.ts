import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-REQUISITOS-DE-CRIACAO (F1) — T-10: a migração do pátio da OS só acrescenta (uma coluna vazia, a chave para o pátio da mesma
// organização e o índice), qualquer prefixo com falha não deixa resto, e a volta escrita no cabeçalho desfaz e permite reaplicar.

const MIGRATION = "prisma/migrations/20261224100000_work_order_yard/migration.sql";
const connectionString = process.env.DATABASE_URL;
const source = readFileSync(new URL(`../${MIGRATION}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

type Client = ReturnType<typeof createPrismaClient>;
type Shape = { readonly column: string | null; readonly key: string | null; readonly index: string | null };
const EMPTY: Shape = { column: null, key: null, index: null };
const FULL: Shape = {
  column: "uuid, aceita vazio, sem valor inicial",
  key: "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  index: "CREATE INDEX work_orders_tenant_id_yard_id_idx ON public.work_orders USING btree (tenant_id, yard_id)",
};

const statements = (sql: string) => sql.split(/;\s*(?:\n|$)/).map((item) => item.trim()).filter(Boolean);
const code = source.split("\n").filter((line) => line.trim() && !line.trim().startsWith("--")).join("\n");
const forward = statements(code).filter((item) => !/^(BEGIN|COMMIT)$/i.test(item));
const rollback = statements(source.split("\n").filter((line) => /^--\s{3}\S/.test(line)).map((line) => line.replace(/^--\s+/, "")).join("\n"));

async function shape(client: Client): Promise<Shape> {
  const [row] = await client.$queryRawUnsafe<Shape[]>(`
    SELECT (SELECT format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ', obrigatória' ELSE ', aceita vazio' END || CASE WHEN a.atthasdef THEN ', com valor inicial' ELSE ', sem valor inicial' END
              FROM pg_attribute a WHERE a.attrelid = 'public.work_orders'::regclass AND a.attname = 'yard_id' AND NOT a.attisdropped) AS "column",
           (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'work_orders_tenant_id_yard_id_fkey') AS "key",
           (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'work_orders_tenant_id_yard_id_idx') AS "index"`);
  return row!;
}

test("T-10 estático: BEGIN/COMMIT nas pontas, trava com prazo, só acréscimos", () => {
  assert.match(code, /^BEGIN;\nSET LOCAL lock_timeout = '10s';/);
  assert.match(code, /COMMIT;$/);
  assert.equal(forward.length, 4);
  assert.doesNotMatch(code, /\bDROP\b|\bUPDATE\s+"|\bDELETE\s+FROM\b|\bTRUNCATE\b|\bNOT NULL\b|\bDEFAULT\b/i);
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

  test("T-10 migração do pátio da OS aplica, volta e reaplica sem mudar linha", async () => {
    admin ??= createPrismaClient(connectionString);
    const url = new URL(connectionString);
    databaseName = `${decodeURIComponent(url.pathname.slice(1)) || "postgres"}_ospatio_${randomUUID().slice(0, 8)}`;
    assert.match(databaseName, /^[a-z0-9_-]{1,63}$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    url.pathname = `/${databaseName}`;
    const client = (db = createPrismaClient(url.toString()));
    const [tenant, otherTenant, yard, otherYard, unit] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await client.$executeRawUnsafe('CREATE TABLE "yards" ("id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, UNIQUE ("tenant_id", "id"))');
    await client.$executeRawUnsafe('CREATE TABLE "work_orders" ("id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "tenant_id" UUID NOT NULL, "authority_unit_id" UUID)');
    await client.$executeRawUnsafe(`INSERT INTO "yards" VALUES ('${yard}', '${tenant}'), ('${otherYard}', '${otherTenant}')`);
    await client.$executeRawUnsafe(`INSERT INTO "work_orders" ("tenant_id", "authority_unit_id") VALUES ('${tenant}', '${unit}'), ('${tenant}', NULL)`);
    const old = () => client.$queryRawUnsafe('SELECT "id"::text, "tenant_id"::text, "authority_unit_id"::text, xmin::text FROM "work_orders" ORDER BY "id"');
    const before = await old();
    assert.deepEqual(await shape(client), EMPTY);

    for (let prefix = 1; prefix <= forward.length; prefix += 1) {
      await assert.rejects(client.$transaction([...forward.slice(0, prefix).map((item) => client.$executeRawUnsafe(item)), client.$executeRawUnsafe(`SELECT * FROM falha_do_prefixo_${prefix}`)]));
      assert.deepEqual(await shape(client), EMPTY, `prefixo ${prefix}: nada aplicado pela metade`);
    }
    const apply = (items: readonly string[]) => client.$transaction(items.map((item) => client.$executeRawUnsafe(item)));
    await apply(forward);
    assert.deepEqual([await shape(client), await old()], [FULL, before], "cria tudo e não toca linha antiga");
    const [{ filled }] = await client.$queryRawUnsafe<Array<{ filled: number }>>('SELECT count("yard_id")::int AS filled FROM "work_orders"') as [{ filled: number }];
    assert.equal(filled, 0, "nenhuma OS antiga ganha pátio sozinha");

    const insert = (tenantId: string, yardId: string) => client.$executeRawUnsafe('INSERT INTO "work_orders" ("tenant_id", "yard_id") VALUES ($1::uuid, $2::uuid)', tenantId, yardId);
    await insert(tenant, yard);
    await assert.rejects(insert(tenant, otherYard), /work_orders_tenant_id_yard_id_fkey|Foreign key constraint/, "pátio de outra organização");
    await assert.rejects(client.$executeRawUnsafe(`DELETE FROM "yards" WHERE "id" = '${yard}'`), /work_orders_tenant_id_yard_id_fkey|Foreign key constraint/, "pátio com OS não se apaga");

    assert.equal(rollback.length, 3, "a volta está escrita no cabeçalho");
    await apply(rollback);
    assert.deepEqual(await shape(client), EMPTY, "a volta desfaz");
    await apply(forward);
    assert.deepEqual(await shape(client), FULL, "e reaplica");
  });
}
