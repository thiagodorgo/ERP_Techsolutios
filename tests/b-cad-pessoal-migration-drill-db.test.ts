import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const { Client } = createRequire(import.meta.url)("pg");
const migration = new URL("../prisma/migrations/20261229113200_user_personal_data/migration.sql", import.meta.url);

async function clientWithUsers() {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessário para o drill");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("CREATE TEMP TABLE users (tenant_id text NOT NULL, document_key text)");
  return client;
}

test("migração recusa duplicados e preserva dados sem criar colunas", async () => {
  const client = await clientWithUsers();
  try {
    await client.query("INSERT INTO users VALUES ('a', '111'), ('a', '111')");
    await assert.rejects(client.query(await readFile(migration, "utf8")), /CPF duplicado: 1 grupos/);
    await client.query("ROLLBACK");
    const rows = await client.query("SELECT document_key FROM users ORDER BY document_key");
    assert.deepEqual(rows.rows.map((r: { document_key: string }) => r.document_key), ["111", "111"]);
    const columns = await client.query("SELECT attname FROM pg_attribute WHERE attrelid = 'pg_temp.users'::regclass AND attname = 'phone' AND NOT attisdropped");
    assert.equal(columns.rowCount, 0);
  } finally { await client.end(); }
});

test("migração permite CPF em organizações diferentes e impede duplicação na mesma", async () => {
  const client = await clientWithUsers();
  try {
    await client.query("INSERT INTO users VALUES ('a', '111'), ('b', '111'), ('a', NULL), ('a', NULL)");
    await client.query(await readFile(migration, "utf8"));
    await assert.rejects(client.query("INSERT INTO users VALUES ('a', '111')"), (error: { code?: string }) => error.code === "23505");
    await client.query("INSERT INTO users (tenant_id, document_key) VALUES ('c', '111')");
    // O PostgreSQL mostra a tabela temporária como `pg_temp.` ou `pg_temp_N.`, conforme a versão: aceita os dois.
    const index = await client.query("SELECT pg_get_indexdef(i.indexrelid) AS indexdef FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = 'pg_temp.users'::regclass AND c.relname = 'users_tenant_id_document_key_key'");
    assert.equal(index.rowCount, 1);
    assert.match(index.rows[0].indexdef, /^CREATE UNIQUE INDEX users_tenant_id_document_key_key ON pg_temp(?:_\d+)?\.users USING btree \(tenant_id, document_key\)$/);
  } finally { await client.end(); }
});
