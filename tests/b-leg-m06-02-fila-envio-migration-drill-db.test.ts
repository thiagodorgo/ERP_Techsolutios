import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const MIGRATION = "20270108033300_auction_lot_outbox_attempts";

test("CA-P10: migração da fila preserva a linha PENDING ao aplicar, desfazer e reaplicar", async () => {
  const migrationRoot = new URL("../prisma/migrations/", import.meta.url);
  const migrations = (await readdir(migrationRoot)).filter((name) => /^\d{14}_auction_lot_outbox_attempts$/.test(name));
  assert.deepEqual(migrations, [MIGRATION]);
  const sql = await readFile(new URL(`${MIGRATION}/migration.sql`, migrationRoot), "utf8");
  const statements = splitStatements(sql);
  assert.deepEqual(statements.map(({ code }) => code.split(/\s+/, 1)[0]), ["BEGIN", "ALTER", "COMMIT"]);

  const rollbackPrefix = "-- rollback: ";
  const rollback = sql.split(/\r?\n/)
    .filter((line) => line.startsWith(rollbackPrefix))
    .map((line) => line.slice(rollbackPrefix.length))
    .join("\n");
  assert.deepEqual(splitStatements(rollback).map(({ code }) => code.split(/\s+/, 1)[0]), ["BEGIN", "ALTER", "COMMIT"]);

  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório para o drill");
  const client = new Client({ connectionString });
  await client.connect();
  try {
    // Estrutura anterior à migração, em uma tabela privada desta conexão.
    await client.query(`
      SET search_path TO pg_temp;
      CREATE TEMP TABLE auction_lot_dispatch_outboxes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL,
        dispatch_id uuid NOT NULL,
        idempotency_key text NOT NULL UNIQUE,
        event_type text NOT NULL,
        payload jsonb,
        status text NOT NULL DEFAULT 'PENDING',
        created_at timestamptz(6) NOT NULL DEFAULT now()
      );
      INSERT INTO pg_temp.auction_lot_dispatch_outboxes
        (id, tenant_id, dispatch_id, idempotency_key, event_type, payload, status, created_at)
      VALUES (
        '60000000-0000-4000-8000-000000000001',
        '60000000-0000-4000-8000-000000000002',
        '60000000-0000-4000-8000-000000000003',
        '60000000-0000-4000-8000-000000000003:send:1',
        'auction.lot_dispatch.send_requested',
        '{"attempt_id":"60000000-0000-4000-8000-000000000004"}',
        'PENDING',
        '2026-12-27T20:00:00Z'
      );
    `);

    const snapshot = async () => (await client.query("SELECT * FROM pg_temp.auction_lot_dispatch_outboxes")).rows;
    const columns = async () => (await client.query(`
      SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
             a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS default_value
        FROM pg_attribute a
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE a.attrelid = 'pg_temp.auction_lot_dispatch_outboxes'::regclass
         AND a.attnum > 0 AND NOT a.attisdropped
       ORDER BY a.attnum
    `)).rows;
    const [legacyRow] = await snapshot();
    assert.equal(legacyRow.status, "PENDING");
    const expectedRow = { ...legacyRow, attempts: 0, next_attempt_at: null, processed_at: null, last_error_code: null };
    const legacyColumns = await columns();
    const expectedColumns = [
      ...legacyColumns,
      { name: "attempts", type: "integer", required: true, default_value: "0" },
      { name: "next_attempt_at", type: "timestamp(6) with time zone", required: false, default_value: null },
      { name: "processed_at", type: "timestamp(6) with time zone", required: false, default_value: null },
      { name: "last_error_code", type: "text", required: false, default_value: null },
    ];

    await client.query("BEGIN");
    try {
      await client.query(statements[1]!.text);
      await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
    } finally {
      await client.query("ROLLBACK");
    }
    assert.deepEqual(await snapshot(), [legacyRow]);
    assert.deepEqual(await columns(), legacyColumns);

    await client.query(sql);
    const migratedRows = await snapshot();
    assert.equal(migratedRows[0]?.attempts, 0, "a linha PENDING anterior começa com zero tentativas");
    assert.deepEqual(migratedRows, [expectedRow]);
    assert.deepEqual(await columns(), expectedColumns);

    await client.query(rollback);
    assert.deepEqual(await snapshot(), [legacyRow]);
    assert.deepEqual(await columns(), legacyColumns);

    await client.query(sql);
    assert.deepEqual(await snapshot(), [expectedRow]);
    assert.deepEqual(await columns(), expectedColumns);
  } finally {
    await client.end();
  }
});
