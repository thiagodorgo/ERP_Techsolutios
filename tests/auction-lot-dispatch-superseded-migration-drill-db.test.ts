import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270106144000_auction_lot_dispatch_superseded";

test("migração SUPERSEDED: prefixos são atômicos, volta protege históricos e reaplicação preserva dados", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const sql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0].code, "BEGIN");
  assert.equal(statements.at(-1).code, "COMMIT");
  const rollback = sql.split("\n").filter((line) => line.startsWith("-- rollback: "))
    .map((line) => line.slice("-- rollback: ".length)).join("\n");
  assert.ok(rollback);

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`
      CREATE TEMP TABLE auction_lot_dispatches (
        tenant_id uuid NOT NULL, event_id uuid NOT NULL,
        status text NOT NULL CONSTRAINT auction_lot_dispatches_status_check
          CHECK (status IN ('PREPARING', 'READY', 'SENDING', 'SENT', 'CONFIRMED', 'FAILED'))
      );
      CREATE UNIQUE INDEX auction_lot_dispatches_active_event_key
        ON auction_lot_dispatches (tenant_id, event_id) WHERE status <> 'FAILED';
    `);
    const pair = [randomUUID(), randomUUID()];
    const insert = (status: string) => client.query("INSERT INTO pg_temp.auction_lot_dispatches VALUES ($1, $2, $3)", [...pair, status]);
    const snapshot = async () => (await client.query("SELECT * FROM pg_temp.auction_lot_dispatches ORDER BY status")).rows;
    const index = async () => (await client.query(`
      SELECT indexdef FROM pg_indexes
       WHERE schemaname = pg_my_temp_schema()::regnamespace::text AND indexname = 'auction_lot_dispatches_active_event_key'
    `)).rows;
    const check = async () => (await client.query(`
      SELECT pg_get_constraintdef(oid) AS checkdef FROM pg_constraint
       WHERE conrelid = 'pg_temp.auction_lot_dispatches'::regclass AND conname = 'auction_lot_dispatches_status_check'
    `)).rows;
    await insert("CONFIRMED");
    await insert("FAILED");
    const before = { rows: await snapshot(), index: await index(), check: await check() };
    const body = statements.slice(1, -1);
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await client.query("BEGIN");
      for (const statement of body.slice(0, prefix)) await client.query(statement.text);
      await assert.rejects(client.query("SELECT * FROM pg_temp.migration_prefix_failure"), { code: "42P01" });
      await client.query("ROLLBACK");
      assert.deepEqual({ rows: await snapshot(), index: await index(), check: await check() }, before, `prefixo ${prefix}`);
    }
    await client.query(sql);
    await client.query(rollback);
    assert.deepEqual({ rows: await snapshot(), index: await index(), check: await check() }, before);
    await client.query(sql);
    assert.deepEqual(await snapshot(), before.rows);
    assert.deepEqual(await check(), [{
      checkdef: "CHECK ((status = ANY (ARRAY['PREPARING'::text, 'READY'::text, 'SENDING'::text, 'SENT'::text, 'CONFIRMED'::text, 'FAILED'::text, 'SUPERSEDED'::text])))",
    }]);
    await insert("SUPERSEDED");
    await insert("SUPERSEDED");
    await assert.rejects(insert("READY"), { code: "23505", constraint: "auction_lot_dispatches_active_event_key" });
    await assert.rejects(insert("INVALID"), { code: "23514", constraint: "auction_lot_dispatches_status_check" });
    const after = { rows: await snapshot(), index: await index(), check: await check() };
    await assert.rejects(client.query(rollback), { code: "23514", constraint: "auction_lot_dispatches_status_check" });
    await client.query("ROLLBACK");
    assert.deepEqual({ rows: await snapshot(), index: await index(), check: await check() }, after);
  } finally {
    await client.end();
  }
});
