import "dotenv/config";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270110150000_term_template_user_selected";

test("T-F2d-D7-drill: cada prefixo reverte e só linhas novas recebem FALSE por padrão", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const sql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
  const [begin, ...statements] = splitStatements(sql);
  const commit = statements.pop();
  assert.equal(begin?.code, "BEGIN");
  assert.equal(commit?.code, "COMMIT");
  assert.equal(statements.length, 4);

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`
      CREATE TEMP TABLE branches (id integer PRIMARY KEY, term_template text NOT NULL);
      CREATE TEMP TABLE yards (id integer PRIMARY KEY, term_template text NOT NULL);
      INSERT INTO pg_temp.branches VALUES (1, 'DEFAULT'), (2, 'PRF');
      INSERT INTO pg_temp.yards VALUES (1, 'DEFAULT'), (2, 'PRF');
    `);
    // O SQL da migração usa nomes sem schema. Resolva-os só na sessão do drill.
    await client.query("SET search_path TO pg_temp");
    const snapshot = async () => ({
      branches: (await client.query("SELECT * FROM pg_temp.branches ORDER BY id")).rows,
      yards: (await client.query("SELECT * FROM pg_temp.yards ORDER BY id")).rows,
    });
    const before = await snapshot();

    for (let prefix = 1; prefix <= statements.length; prefix++) {
      await client.query(begin.text);
      for (const statement of statements.slice(0, prefix)) await client.query(statement.text);
      await assert.rejects(client.query("SELECT * FROM pg_temp.term_template_prefix_failure"), { code: "42P01" });
      await client.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `prefixo ${prefix}: colunas e dados revertidos`);
    }

    // Executa o artefato inteiro, com os mesmos limites de transação do deploy.
    await client.query(sql);
    await client.query(`
      INSERT INTO pg_temp.branches (id, term_template) VALUES (3, 'DEFAULT');
      INSERT INTO pg_temp.yards (id, term_template) VALUES (3, 'DEFAULT');
    `);
    const migrated = (rows: typeof before.branches) => [
      ...rows.map((row) => ({ ...row, term_template_user_selected: null })),
      { id: 3, term_template: "DEFAULT", term_template_user_selected: false },
    ];
    assert.deepEqual(await snapshot(), {
      branches: migrated(before.branches),
      yards: migrated(before.yards),
    });
  } finally {
    await client.end();
  }
});
