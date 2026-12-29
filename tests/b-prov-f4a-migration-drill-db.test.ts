import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const stamp = "20270110141000_provider_payment_stamp";
const links = "20270110141100_provider_links_payment";

async function migration(name: string) {
  const sql = await readFile(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  return statements.slice(1, -1).map((statement: { text: string }) => statement.text);
}

test("F4a de/para rejeita órfãos e valida as três FKs sem alterar os IDs", async (t) => {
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
      tenant_id uuid, id uuid, provider text, kind text, UNIQUE (tenant_id, id, kind)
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
  await rejectOrphan(/2 orphan connections, 0 orphan references/);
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
