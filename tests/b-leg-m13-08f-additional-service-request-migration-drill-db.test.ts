import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { Client } from "pg";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const table = "additional_service_requests";
const index = "additional_service_request_action_key";

test("T-08F-03 · migração da tarefa faz ida volta ida e mantém organização, ator e token", async () => {
  const names = (await readdir(migrations)).filter((name) => /^\d{14}_m13_additional_service_requests$/.test(name));
  assert.equal(names.length, 1);
  const sql = await readFile(new URL(names[0] + "/migration.sql", migrations), "utf8");
  assert.match(sql.trim(), /^BEGIN;[\s\S]*COMMIT;$/);

  const schema = "m13_requests_" + randomUUID().replaceAll("-", "");
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "Este teste exige o Postgres do CI.");
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("CREATE SCHEMA " + schema);
    await client.query("SET search_path TO " + schema);
    await client.query("CREATE TABLE users (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))");

    const assertIndex = async () => {
      const { rows } = await client.query(
        "SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 AND indexname = $3",
        [schema, table, index],
      );
      assert.deepEqual(rows.map(({ indexdef }) => indexdef.replace(/\s+/g, " ").trim()), [
        "CREATE UNIQUE INDEX " + index + " ON " + schema + "." + table + " USING btree (tenant_id, requested_by, client_action_id)",
      ]);
    };

    await client.query(sql);
    await assertIndex();
    await client.query("BEGIN; DROP TABLE additional_service_requests; COMMIT;");
    assert.deepEqual((await client.query("SELECT to_regclass($1) AS relation", [schema + "." + table])).rows, [{ relation: null }]);
    await client.query(sql);
    await assertIndex();
  } finally {
    try {
      await client.query("ROLLBACK");
      await client.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    } finally {
      await client.end();
    }
  }
});
