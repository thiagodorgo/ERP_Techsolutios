import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270107224100_reconciliation_ledger_tenant_fk";
const foreignKey = "billing_provider_reconciliations_tenant_id_ledger_id_fkey";

test("conciliação: cada prefixo reverte dados, índices e vínculos do livro", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const sql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0].code, "BEGIN");
  assert.equal(statements.at(-1)!.code, "COMMIT");
  const body = statements.slice(1, -1);
  assert.equal(body.length, 4);

  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE impound_payment_ledgers (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id)
      );
      CREATE TEMP TABLE billing_provider_reconciliations (
        tenant_id uuid NOT NULL, ledger_id uuid NOT NULL UNIQUE,
        CONSTRAINT billing_provider_reconciliations_ledger_id_fkey
          FOREIGN KEY (ledger_id) REFERENCES impound_payment_ledgers(id)
          ON DELETE RESTRICT ON UPDATE CASCADE
      );
      INSERT INTO impound_payment_ledgers VALUES
        ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'),
        ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002');
      INSERT INTO billing_provider_reconciliations SELECT tenant_id, id FROM impound_payment_ledgers
        WHERE id = '00000000-0000-4000-8000-000000000001';
    `);
    const snapshot = async () => ({
      rows: (await db.query("SELECT * FROM pg_temp.billing_provider_reconciliations ORDER BY ledger_id")).rows,
      constraints: (await db.query(`
        SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'pg_temp.billing_provider_reconciliations'::regclass ORDER BY conname
      `)).rows,
      indexes: (await db.query(`
        SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = (SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema())
          AND tablename = 'billing_provider_reconciliations' ORDER BY indexname
      `)).rows,
    });
    const before = await snapshot();
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query(statements[0].text);
      for (const statement of body.slice(0, prefix)) await db.query(statement.text);
      await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      await db.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `prefixo ${prefix}`);
    }

    const mismatch = `INSERT INTO billing_provider_reconciliations VALUES
      ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000003')`;
    await db.query(mismatch);
    const invalid = await snapshot();
    await assert.rejects(db.query(sql), { code: "23503", constraint: foreignKey });
    await db.query("ROLLBACK");
    assert.deepEqual(await snapshot(), invalid);
    await db.query("DELETE FROM billing_provider_reconciliations WHERE ledger_id = '00000000-0000-4000-8000-000000000003'");
    await db.query(sql);
    const applied = await snapshot();
    assert.deepEqual(applied.rows, before.rows);
    assert.deepEqual(applied.constraints.filter((item) => item.definition.startsWith("FOREIGN KEY")), [{
      conname: foreignKey,
      convalidated: true,
      definition: "FOREIGN KEY (tenant_id, ledger_id) REFERENCES impound_payment_ledgers(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    }]);
    assert.deepEqual(applied.indexes.map((item) => item.indexname), [
      "billing_provider_reconciliations_ledger_id_key",
      "billing_provider_reconciliations_tenant_id_ledger_id_key",
    ]);
    await assert.rejects(db.query(mismatch), { code: "23503", constraint: foreignKey });
    await db.query(`INSERT INTO billing_provider_reconciliations SELECT tenant_id, id FROM impound_payment_ledgers
      WHERE id = '00000000-0000-4000-8000-000000000003'`);
  } finally {
    await db.end();
  }
});
