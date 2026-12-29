import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const stamp = "20270110141504_provider_payment_stamp";
const links = "20270110141506_provider_links_payment";
const fiscalLinks = "20270110141502_provider_links_fiscal";
const webhooks = "20270110141503_provider_webhook";

async function migration(name: string) {
  const sql = await readFile(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  return statements.slice(1, -1).map((statement: { text: string }) => statement.text);
}

for (const name of [fiscalLinks, webhooks]) {
  test(`${name}: cada prefixo quebrado reverte todas as alterações`, async (t) => {
    assert.ok(process.env.DATABASE_URL);
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    t.after(async () => {
      try { await db.query("ROLLBACK"); } finally { await db.end(); }
    });
    const schema = `drill_provider_${randomUUID().replaceAll("-", "")}`;
    await db.query("BEGIN");
    await db.query(`CREATE SCHEMA ${schema}; SET LOCAL search_path TO ${schema}`);
    await db.query(`
      CREATE TABLE provider_connections (tenant_id uuid, id uuid, kind text, UNIQUE (tenant_id, id, kind));
      CREATE TABLE impound_payment_intents (tenant_id uuid, id uuid, UNIQUE (tenant_id, id));
      CREATE TABLE fiscal_documents (tenant_id uuid);
    `);
    const catalog = async () => (await db.query<{ object: string }>(`
      SELECT table_name || '.' || column_name AS object
      FROM information_schema.columns WHERE table_schema = current_schema()
      UNION ALL
      SELECT conname AS object FROM pg_constraint
      WHERE connamespace = current_schema()::regnamespace
      ORDER BY object
    `)).rows.map(({ object }) => object);
    const before = await catalog();
    const statements = await migration(name);
    for (let length = 1; length <= statements.length; length += 1) {
      await db.query("SAVEPOINT migration_prefix");
      for (const statement of statements.slice(0, length)) await db.query(statement);
      await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      await db.query("ROLLBACK TO SAVEPOINT migration_prefix");
      await db.query("RELEASE SAVEPOINT migration_prefix");
      assert.deepEqual(await catalog(), before, `prefixo ${length} reverte o catálogo inteiro`);
    }
    for (const statement of statements) await db.query(statement);
    const applied = await catalog();
    if (name === fiscalLinks) {
      assert.ok(applied.includes("fiscal_documents_provider_connection_fkey"));
      assert.ok(applied.includes("fiscal_documents.provider_connection_id"));
    } else {
      assert.ok(applied.includes("provider_webhook_routes.webhook_key_hash"));
      assert.ok(applied.includes("provider_webhook_events_intent_fkey"));
    }
  });
}

test("F4a preserva conexões legadas sem alvo e protege novos vínculos", async (t) => {
  assert.ok(process.env.DATABASE_URL);
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  t.after(async () => {
    try { await db.query("ROLLBACK"); } finally { await db.end(); }
  });
  await db.query("BEGIN");
  await db.query("SET LOCAL search_path TO pg_temp");
  // Objetos temporários mínimos para exercitar o SQL real sobre o estado anterior.
  await db.query(`
    CREATE TEMP TABLE payment_connections (tenant_id uuid, id uuid, provider text);
    CREATE TEMP TABLE provider_connections (
      tenant_id uuid, id uuid PRIMARY KEY, provider text, kind text, UNIQUE (tenant_id, id, kind)
    );
    CREATE TEMP TABLE impound_payment_intents (
      tenant_id uuid, id uuid, provider text, payment_connection_id uuid,
      payment_group_id uuid, payment_group_connection_id uuid, UNIQUE (tenant_id, id)
    );
    CREATE TEMP TABLE impound_payment_refs (
      tenant_id uuid, intent_id uuid, provider text, payment_connection_id uuid,
      payment_group_id uuid, payment_group_connection_id uuid
    );
  `);
  const tenant = randomUUID();
  const connection = randomUUID();
  const intent = randomUUID();
  await db.query("INSERT INTO payment_connections VALUES ($1, $2, 'stripe')", [tenant, connection]);
  await db.query("INSERT INTO impound_payment_intents VALUES ($1, $2, 'stripe', $3)", [tenant, intent, connection]);
  await db.query("INSERT INTO impound_payment_refs VALUES ($1, $2, 'stripe', $3)", [tenant, intent, connection]);
  for (const statement of await migration(stamp)) await db.query(statement);
  const statements = await migration(links);
  async function apply() {
    for (const statement of statements) await db.query(statement);
  }
  async function rejectOrphan(message: RegExp) {
    await db.query("SAVEPOINT before_links");
    await assert.rejects(apply(), { code: "P0001", message });
    await db.query("ROLLBACK TO SAVEPOINT before_links");
    const { rows } = await db.query(`
      SELECT conname FROM pg_constraint WHERE conrelid IN
        ('pg_temp.impound_payment_intents'::regclass, 'pg_temp.impound_payment_refs'::regclass)
        AND contype = 'f'
    `);
    assert.deepEqual(rows, []);
  }
  await db.query("SAVEPOINT historical_links");
  await apply();
  const historicalConstraints = await db.query(`
    SELECT conname, convalidated FROM pg_constraint WHERE conrelid IN
      ('pg_temp.impound_payment_intents'::regclass, 'pg_temp.impound_payment_refs'::regclass)
      AND contype = 'f' ORDER BY conname
  `);
  assert.deepEqual(historicalConstraints.rows, [
    { conname: "impound_payment_intents_connection_fkey", convalidated: false },
    { conname: "impound_payment_refs_connection_fkey", convalidated: false },
    { conname: "impound_payment_refs_intent_fkey", convalidated: true },
  ]);
  const oldIntent = await db.query("SELECT tenant_id, id, provider, payment_connection_id FROM impound_payment_intents");
  const oldRef = await db.query("SELECT tenant_id, intent_id, provider, payment_connection_id FROM impound_payment_refs");
  assert.deepEqual(oldIntent.rows, [{ tenant_id: tenant, id: intent, provider: "stripe", payment_connection_id: connection }]);
  assert.deepEqual(oldRef.rows, [{ tenant_id: tenant, intent_id: intent, provider: "stripe", payment_connection_id: connection }]);

  const newIntent = randomUUID();
  await db.query("SAVEPOINT refuse_intent");
  await assert.rejects(db.query("INSERT INTO impound_payment_intents VALUES ($1, $2, 'stripe', $3)", [tenant, newIntent, connection]), {
    code: "23503", constraint: "impound_payment_intents_connection_fkey",
  });
  await db.query("ROLLBACK TO SAVEPOINT refuse_intent");
  const newConnection = randomUUID();
  await db.query("INSERT INTO provider_connections VALUES ($1, $2, 'stripe', 'payment')", [tenant, newConnection]);
  await db.query("INSERT INTO impound_payment_intents VALUES ($1, $2, 'stripe', $3)", [tenant, newIntent, newConnection]);
  await db.query("SAVEPOINT refuse_ref");
  await assert.rejects(db.query("INSERT INTO impound_payment_refs VALUES ($1, $2, 'stripe', $3)", [tenant, newIntent, connection]), {
    code: "23503", constraint: "impound_payment_refs_connection_fkey",
  });
  await db.query("ROLLBACK TO SAVEPOINT refuse_ref");
  const newRef = await db.query("INSERT INTO impound_payment_refs VALUES ($1, $2, 'stripe', $3)", [tenant, newIntent, newConnection]);
  assert.equal(newRef.rowCount, 1);
  await db.query("ROLLBACK TO SAVEPOINT historical_links");

  await db.query("INSERT INTO provider_connections VALUES ($1, $2, 'stripe', 'payment')", [tenant, connection]);
  await db.query("UPDATE provider_connections SET kind = 'invoice'");
  await rejectOrphan(/2 orphan connections, 0 orphan references/);
  await db.query("UPDATE provider_connections SET kind = 'payment'");
  await db.query("UPDATE provider_connections SET provider = 'asaas'");
  await rejectOrphan(/2 orphan connections, 0 orphan references/);
  await db.query("UPDATE provider_connections SET provider = 'stripe'");
  await db.query("UPDATE payment_connections SET provider = 'asaas'");
  await rejectOrphan(/2 orphan connections, 0 orphan references/);
  await db.query("UPDATE payment_connections SET provider = 'stripe'");
  await db.query("UPDATE impound_payment_refs SET intent_id = $1", [randomUUID()]);
  await rejectOrphan(/0 orphan connections, 1 orphan references/);
  await db.query("UPDATE impound_payment_refs SET intent_id = $1", [intent]);
  await db.query("UPDATE provider_connections SET tenant_id = $1", [randomUUID()]);
  await rejectOrphan(/2 orphan connections, 0 orphan references/);
  await db.query("UPDATE provider_connections SET tenant_id = $1", [tenant]);
  await apply();

  const { rows } = await db.query(`
    SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid IN
      ('pg_temp.impound_payment_intents'::regclass, 'pg_temp.impound_payment_refs'::regclass)
      AND contype = 'f' ORDER BY conname
  `);
  const connectionFk = "FOREIGN KEY (tenant_id, payment_connection_id, provider_kind) REFERENCES provider_connections(tenant_id, id, kind) ON DELETE RESTRICT";
  assert.deepEqual(rows, [
    { conname: "impound_payment_intents_connection_fkey", convalidated: true, definition: connectionFk },
    { conname: "impound_payment_refs_connection_fkey", convalidated: true, definition: connectionFk },
    { conname: "impound_payment_refs_intent_fkey", convalidated: true,
      definition: "FOREIGN KEY (tenant_id, intent_id) REFERENCES impound_payment_intents(tenant_id, id) ON DELETE RESTRICT" },
  ]);
  for (const table of ["impound_payment_intents", "impound_payment_refs"]) {
    const result = await db.query(`SELECT payment_connection_id, provider_source, provider_kind FROM ${table}`);
    assert.deepEqual(result.rows, [{ payment_connection_id: connection, provider_source: null, provider_kind: "payment" }]);
  }
  await db.query("SAVEPOINT wrong_kind");
  const invoice = randomUUID();
  await db.query("INSERT INTO provider_connections VALUES ($1, $2, 'focusnfe', 'invoice')", [tenant, invoice]);
  await assert.rejects(db.query("UPDATE impound_payment_intents SET payment_connection_id = $1", [invoice]), {
    code: "23503", constraint: "impound_payment_intents_connection_fkey",
  });
  await db.query("ROLLBACK TO SAVEPOINT wrong_kind");
  await assert.rejects(db.query("UPDATE impound_payment_refs SET provider_kind = 'invoice'"), {
    code: "23514", constraint: "impound_payment_refs_provider_kind_check",
  });
});
