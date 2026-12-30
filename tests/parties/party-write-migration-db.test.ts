import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Client } from "pg";

const migration = new URL("../../prisma/migrations/20270117080100_party_write_receipts/migration.sql", import.meta.url);
const databaseUrl = process.env.DATABASE_URL;

test("T-FPARTESB-MIGRACAO-DB: sobe, volta e sobe novamente o recibo", { skip: !databaseUrl }, async () => {
  const client = new Client({ connectionString: databaseUrl });
  const schema = "party_write_drill_" + randomUUID().replaceAll("-", "");
  const sql = await readFile(migration, "utf8");
  const match = /^\s*(?:--[^\n]*\n)*BEGIN;\s*([\s\S]*?)\s*COMMIT;\s*$/.exec(sql);
  assert.ok(match, "o SQL explicita BEGIN e COMMIT");

  await client.connect();
  try {
    // O schema de prova e a tabela de usuários mínima também somem no rollback externo.
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path = "${schema}", pg_catalog`);
    await client.query("CREATE TABLE users (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id))");
    const table = async () => (await client.query<{ name: string | null }>(
      "SELECT to_regclass('party_write_receipts')::text AS name",
    )).rows[0]?.name;
    assert.equal(await table(), null);

    await client.query(match[1]!);
    assert.equal(await table(), "party_write_receipts");
    const { rows } = await client.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'party_write_receipts_pkey'",
      [schema],
    );
    assert.deepEqual(rows, [{
      indexdef: `CREATE UNIQUE INDEX party_write_receipts_pkey ON ${schema}.party_write_receipts USING btree (tenant_id, actor_user_id, client_action_id)`,
    }]);
    await client.query("DROP TABLE party_write_receipts");
    assert.equal(await table(), null);
    await client.query(match[1]!);
    assert.equal(await table(), "party_write_receipts");
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
