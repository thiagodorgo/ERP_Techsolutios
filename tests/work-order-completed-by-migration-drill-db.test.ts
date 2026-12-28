import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

// B-APP-PONTA-A-PONTA FP-5a — ensaio por prefixo da migração que cria work_orders.completed_by: interrompida em qualquer
// ponto não deixa rastro, não altera OS antiga, volta e reaplica. Tabelas temporárias: não toca o banco migrado.
const migration = "20270107213500_work_order_completed_by";

test("migração completed_by: prefixos atômicos, OS antiga intacta, volta e reaplicação", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const sql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0].code, "BEGIN");
  assert.equal(statements.at(-1)!.code, "COMMIT");
  const rollback = sql.split("\n").filter((line) => line.startsWith("-- rollback: "))
    .map((line) => line.slice("-- rollback: ".length)).join("\n");
  assert.ok(rollback);

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`
      CREATE TEMP TABLE users (tenant_id uuid NOT NULL, id uuid PRIMARY KEY, UNIQUE (tenant_id, id));
      CREATE TEMP TABLE work_orders (tenant_id uuid NOT NULL, id uuid PRIMARY KEY, status text NOT NULL, completed_at timestamptz(6));
    `);
    const tenant = randomUUID();
    const user = randomUUID();
    await client.query("INSERT INTO users VALUES ($1, $2)", [tenant, user]);
    await client.query("INSERT INTO work_orders VALUES ($1, $2, 'completed', now())", [tenant, randomUUID()]);
    const snapshot = async () => ({
      rows: (await client.query("SELECT * FROM pg_temp.work_orders ORDER BY id")).rows,
      constraints: (await client.query(`
        SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
         WHERE conrelid = 'pg_temp.work_orders'::regclass AND contype = 'f' ORDER BY conname
      `)).rows,
    });
    const before = await snapshot();
    const body = statements.slice(1, -1);
    assert.equal(body.length, 2);
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await client.query("BEGIN");
      for (const statement of body.slice(0, prefix)) await client.query(statement.text);
      await assert.rejects(client.query("SELECT * FROM pg_temp.migration_prefix_failure"), { code: "42P01" });
      await client.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `prefixo ${prefix}`);
    }
    await client.query(sql);
    const applied = await snapshot();
    assert.deepEqual(applied.rows, before.rows.map((row) => ({ ...row, completed_by: null })), "a OS antiga só ganha o vazio");
    assert.deepEqual(applied.constraints.map((item) => item.conname), ["work_orders_tenant_id_completed_by_fkey"]);
    await client.query(rollback);
    assert.deepEqual(await snapshot(), before);
    await client.query(sql);
    await client.query("INSERT INTO work_orders VALUES ($1, $2, 'completed', now(), $3)", [tenant, randomUUID(), user]);
    await assert.rejects(
      client.query("INSERT INTO work_orders VALUES ($1, $2, 'completed', now(), $3)", [randomUUID(), randomUUID(), user]),
      { code: "23503", constraint: "work_orders_tenant_id_completed_by_fkey" },
      "usuário de outra organização não pode constar como quem concluiu",
    );
  } finally {
    await client.end();
  }
});
