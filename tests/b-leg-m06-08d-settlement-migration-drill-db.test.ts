import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

test("repartição: o banco recusa venda importada", async () => {
  const sql = readFileSync("prisma/migrations/20261229120100_settlement_refuses_legacy_sale/migration.sql", "utf8").replaceAll("\r\n", "\n");
  const body = sql.match(/^BEGIN;\n([\s\S]+?)\nCOMMIT;/m)?.[1];
  assert.ok(body);
  const rollback = sql.split("-- ROLLBACK")[1]!.split("\n").filter((line) => line.startsWith("-- DROP ")).map((line) => line.slice(3)).join("\n");
  assert.equal(rollback.split("\n").length, 2);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    // O drill trabalha apenas com as duas tabelas da regra, em esquema descartado no rollback.
    const schema = "sale_" + randomUUID().replaceAll("-", "");
    await client.query(`CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE settlements (tenant_id uuid, process_id uuid, sold_round int);
      CREATE TABLE auction_attempts (tenant_id uuid, process_id uuid, round_number int, outcome text, origin text);
    `);
    const tenant = randomUUID();
    const process = randomUUID();
    await client.query(`INSERT INTO auction_attempts VALUES
      ($1, $2, 1, 'SOLD', 'LEGACY_IMPORT'), ($1, $2, 2, 'DESERTED', 'MANUAL'),
      ($1, $2, 3, 'SOLD', 'MANUAL'), ($1, $2, 4, 'SOLD', 'FILE_IMPORT')`, [tenant, process]);
    const insert = (round: number | null, org = tenant, id = process) =>
      client.query("INSERT INTO settlements VALUES ($1, $2, $3)", [org, id, round]);
    const reject = async (round: number | null, org = tenant, id = process) => {
      await client.query("SAVEPOINT refusal");
      await assert.rejects(insert(round, org, id), { message: "settlement_legacy_sale" });
      await client.query("ROLLBACK TO SAVEPOINT refusal");
    };
    const verify = async () => {
      const trigger = await client.query(`SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger
        WHERE tgrelid = 'settlements'::regclass AND tgname = 'settlement_refuses_legacy_sale'`);
      assert.equal(trigger.rows[0]?.definition, `CREATE TRIGGER settlement_refuses_legacy_sale BEFORE INSERT ON ${schema}.settlements FOR EACH ROW EXECUTE FUNCTION reject_legacy_sale_settlement()`);
      for (const round of [null, 1, 2, 5]) await reject(round);
      await reject(3, randomUUID());
      await reject(3, tenant, randomUUID());
      await insert(3);
      await insert(4);
    };
    await client.query(body);
    await verify();
    await client.query(rollback);
    await insert(1);
    await client.query(body);
    await verify();
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
