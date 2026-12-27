import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const migration = new URL("../prisma/migrations/20270102102000_service_quote_complete/migration.sql", import.meta.url);
const source = readFileSync(migration, "utf8").split(/\r?\n/).filter((line) => !line.startsWith("--")).join("\n").trim();
const commands = source.split(";").map((sql) => sql.trim()).filter(Boolean);
const forward = commands.slice(1, -1);
const nullable = [
  "activation_mode", "client_action_hash", "client_action_id", "destination_address", "destination_city",
  "destination_latitude", "destination_longitude", "destination_state", "destination_zip_code", "owner_name",
  "rejected_at", "rejected_by", "rejection_reason", "service_address", "service_city", "service_latitude",
  "service_longitude", "service_state", "service_zip_code", "vehicle_color", "vehicle_model", "vehicle_plate", "yard_id",
];
const indexes = [
  {
    indexname: "service_quotes_client_action_key",
    indexdef: "CREATE UNIQUE INDEX service_quotes_client_action_key ON public.service_quotes USING btree (tenant_id, created_by, client_action_id) WHERE (client_action_id IS NOT NULL)",
  },
  {
    indexname: "service_quotes_tenant_id_yard_id_idx",
    indexdef: "CREATE INDEX service_quotes_tenant_id_yard_id_idx ON public.service_quotes USING btree (tenant_id, yard_id)",
  },
];

test("[CA-10] SQL aditivo e transacional", () => {
  assert.deepEqual([commands[0], commands.at(-1)], ["BEGIN", "COMMIT"]);
  assert.equal(forward.length, 4);
  assert.doesNotMatch(source, /\bDROP\b|\bDELETE\s+FROM\b|\bTRUNCATE\b|\bUPDATE\s+"service_quotes"/i);
});

test("[CA-10] prefixos falhos preservam linhas e a migração mantém RLS, FK, índices e defaults", { skip: !connectionString }, async () => {
  const connection = new URL(connectionString!);
  const databaseName = "orcamento_drill_" + randomUUID().replaceAll("-", "");
  const admin = createPrismaClient(connection.toString());
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let created = false;
  try {
    await admin.$executeRawUnsafe('CREATE DATABASE "' + databaseName + '" TEMPLATE template0');
    created = true;
    connection.pathname = "/" + databaseName;
    const client = (db = createPrismaClient(connection.toString()));
    await client.$executeRaw`CREATE TABLE yards (tenant_id UUID NOT NULL, id UUID NOT NULL, PRIMARY KEY (tenant_id, id))`;
    await client.$executeRaw`
      CREATE TABLE service_quotes (
        id UUID PRIMARY KEY, tenant_id UUID NOT NULL, created_by UUID, status TEXT NOT NULL,
        frozen_total DECIMAL(12,2) NOT NULL
      )`;
    await client.$executeRaw`ALTER TABLE service_quotes ENABLE ROW LEVEL SECURITY`;
    await client.$executeRaw`ALTER TABLE service_quotes FORCE ROW LEVEL SECURITY`;
    await client.$executeRaw`
      CREATE POLICY quote_organization ON service_quotes USING (tenant_id::text = current_setting('app.tenant_id', true))`;
    const tenant = randomUUID();
    await client.$executeRaw`
      INSERT INTO service_quotes (id, tenant_id, created_by, status, frozen_total) VALUES
        (${randomUUID()}::uuid, ${tenant}::uuid, NULL, 'approved', 90.25),
        (${randomUUID()}::uuid, ${tenant}::uuid, NULL, 'draft', 30)`;

    const oldRows = () => client.$queryRaw`SELECT id, tenant_id, created_by, status, frozen_total, xmin::text FROM service_quotes ORDER BY id`;
    const columnNames = async () => (await client.$queryRaw<Array<{ name: string }>>`
      SELECT attname::text AS name FROM pg_attribute
      WHERE attrelid = 'service_quotes'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attname`).map(({ name }) => name);
    const security = () => client.$queryRaw`
      SELECT c.relrowsecurity, c.relforcerowsecurity, pg_get_expr(p.polqual, c.oid) AS predicate
      FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.oid = 'service_quotes'::regclass`;
    const original = await oldRows();
    const originalColumns = await columnNames();
    const originalSecurity = await security();
    for (let count = 1; count <= forward.length; count++) {
      await assert.rejects(client.$transaction([
        ...forward.slice(0, count).map((sql) => client.$executeRawUnsafe(sql)),
        client.$executeRaw`SELECT CAST('falha no prefixo' AS integer)`,
      ]), /invalid input syntax/);
      assert.deepEqual(await columnNames(), originalColumns, "prefixo " + count);
      assert.deepEqual(await oldRows(), original);
      assert.deepEqual(await security(), originalSecurity);
    }

    await client.$transaction(forward.map((sql) => client.$executeRawUnsafe(sql)));
    assert.deepEqual(await oldRows(), original);
    assert.deepEqual(await security(), originalSecurity);
    assert.deepEqual(await columnNames(), [...originalColumns, ...nullable, "version"].sort());
    const rows = await client.$queryRaw<Array<{ data: Record<string, unknown> }>>`SELECT to_jsonb(q) AS data FROM service_quotes q`;
    assert.equal(rows.length, 2);
    for (const { data } of rows) {
      assert.equal(data.version, 1);
      for (const column of nullable) assert.equal(data[column], null, column);
    }
    const version = await client.$queryRaw`
      SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'service_quotes' AND column_name = 'version'`;
    assert.deepEqual(version, [{ is_nullable: "NO", column_default: "1" }]);
    assert.deepEqual(await client.$queryRaw`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'service_quotes'
        AND indexname IN ('service_quotes_tenant_id_yard_id_idx', 'service_quotes_client_action_key') ORDER BY indexname`, indexes);
    assert.deepEqual(await client.$queryRaw`
      SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'service_quotes'::regclass AND conname = 'service_quotes_tenant_id_yard_id_fkey'`,
    [{ definition: "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" }]);

    const actorMigration = new URL("../prisma/migrations/20270105140000_service_quote_action_actor/migration.sql", import.meta.url);
    const actorStatements = readFileSync(actorMigration, "utf8")
      .split(/\r?\n/).filter((line) => !line.startsWith("--")).join("\n")
      .split(";").map((sql) => sql.trim()).filter(Boolean);
    await client.$transaction(actorStatements.slice(1, -1).map((sql) => client.$executeRawUnsafe(sql)));
    assert.deepEqual(await oldRows(), original, "preserva orçamentos legados sem autor e sem chave");
    assert.deepEqual(await client.$queryRaw`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'service_quotes' AND indexname IN ('service_quotes_client_action_key', 'service_quotes_client_action_actor_key')`,
    [{ indexdef: "CREATE UNIQUE INDEX service_quotes_client_action_actor_key ON public.service_quotes USING btree (tenant_id, created_by, client_action_id) WHERE ((client_action_id IS NOT NULL) AND (created_by IS NOT NULL))" }]);
    await assert.rejects(
      client.$executeRaw`UPDATE service_quotes SET client_action_id = 'sem-autor' WHERE tenant_id = ${tenant}::uuid`,
      /service_quotes_client_action_actor_chk/,
    );
    assert.deepEqual(await oldRows(), original, "a recusa preserva as linhas legadas");
  } finally {
    await db?.$disconnect();
    try {
      if (created) await admin.$executeRawUnsafe('DROP DATABASE "' + databaseName + '"');
    } finally {
      await admin.$disconnect();
    }
  }
});
