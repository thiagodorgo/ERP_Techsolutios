import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

test("estado recebido de compras · rollback preserva o CHECK em cada prefixo", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const client = new Client({ connectionString });
  const schema = "purchase_received_" + randomUUID().replaceAll("-", "");
  const migration = await readFile(new URL(
    "../prisma/migrations/20270112000000_add_purchase_order_received_status/migration.sql",
    import.meta.url,
  ), "utf8");
  const statements = splitStatements(migration);
  assert.match(statements[0]!.text, /^BEGIN$/i);
  assert.match(statements.at(-1)!.text, /^COMMIT$/i);
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE purchase_orders (
        status text NOT NULL,
        CONSTRAINT purchase_orders_status_check CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'ordered', 'canceled'))
      )
    `);
    const readConstraint = async () => (await client.query(`
      SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'purchase_orders'::regclass AND conname = 'purchase_orders_status_check'
    `)).rows;
    const original = await readConstraint();
    assert.equal(original.length, 1);
    const body = statements.slice(1, -1);
    for (const [position] of body.entries()) {
      await client.query("BEGIN");
      try {
        for (const statement of body.slice(0, position + 1)) await client.query(statement.text);
        await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
      } finally {
        await client.query("ROLLBACK");
      }
      assert.deepEqual(await readConstraint(), original, `prefixo ${position + 1}`);
    }
    await assert.rejects(client.query("INSERT INTO purchase_orders VALUES ('received')"), { code: "23514" });
    await client.query(migration);
    await client.query("INSERT INTO purchase_orders VALUES ('received')");
    await assert.rejects(client.query("INSERT INTO purchase_orders VALUES ('unknown')"), { code: "23514" });
  } finally {
    await client.query("ROLLBACK");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
