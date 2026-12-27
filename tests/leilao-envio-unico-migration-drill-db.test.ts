import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270102110000_lot_send_unique";
const sql = readFileSync(`prisma/migrations/${migration}/migration.sql`, "utf8");
const statements = splitStatements(sql);

test("envio único: prefixos revertem e duplicados impedem a migração sem perda", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  assert.equal(statements[0].code, "BEGIN");
  assert.equal(statements.at(-1).code, "COMMIT");
  const body = statements.slice(1, -1);
  assert.equal(body.length, 4);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("CREATE TEMP TABLE auction_lot_dispatches (tenant_id uuid, event_id uuid, status text NOT NULL)");
    const tenant = randomUUID();
    const event = randomUUID();
    await client.query("INSERT INTO auction_lot_dispatches VALUES ($1,$2,'PREPARING'),($1,$2,'FAILED')", [tenant, event]);
    const snapshot = async () => (await client.query("SELECT tenant_id, event_id, status FROM pg_temp.auction_lot_dispatches ORDER BY status")).rows;
    const index = async () => (await client.query("SELECT indexdef FROM pg_indexes WHERE schemaname = pg_my_temp_schema()::regnamespace::text AND indexname = 'auction_lot_dispatches_active_event_key'")).rows;
    const before = await snapshot();
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await client.query("BEGIN");
      for (const statement of body.slice(0, prefix)) await client.query(statement.text);
      await assert.rejects(client.query("SELECT * FROM migration_prefix_failure"), { code: "42P01" });
      await client.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `prefixo ${prefix}: dados intactos`);
      assert.deepEqual(await index(), [], `prefixo ${prefix}: índice revertido`);
    }
    await client.query("INSERT INTO pg_temp.auction_lot_dispatches VALUES ($1,$2,'SENT')", [tenant, event]);
    const duplicated = await snapshot();
    await assert.rejects(client.query(sql), /1 leilão\(ões\) com mais de um envio ativo/);
    await client.query("ROLLBACK");
    assert.deepEqual(await snapshot(), duplicated);
    assert.deepEqual(await index(), []);
    await client.query("UPDATE pg_temp.auction_lot_dispatches SET status='FAILED' WHERE status='SENT'");
    await client.query(sql);
    assert.deepEqual(await index(), [{ indexdef: `CREATE UNIQUE INDEX auction_lot_dispatches_active_event_key ON pg_temp.auction_lot_dispatches USING btree (tenant_id, event_id) WHERE (status <> 'FAILED'::text)` }]);
    await assert.rejects(client.query("INSERT INTO pg_temp.auction_lot_dispatches VALUES ($1,$2,'READY')", [tenant, event]), { code: "23505" });
    assert.equal((await snapshot()).length, 3);
  } finally {
    await client.end();
  }
});
