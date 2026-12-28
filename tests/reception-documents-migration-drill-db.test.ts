import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270107231100_reception_documents";

test("documentos de recepção revertem cada prefixo e reaplicam a definição completa", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const sql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  const body = statements.slice(1, -1);
  assert.deepEqual([statements[0]?.code, statements.at(-1)?.code, body.length], ["BEGIN", "COMMIT", 4]);

  const schema = `reception_documents_${randomUUID().replaceAll("-", "")}`;
  const db = new Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 15_000 });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    await db.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE impound_processes (
        tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL, PRIMARY KEY (tenant_id, id)
      );
      CREATE TABLE users (
        tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL, PRIMARY KEY (tenant_id, id)
      );
    `);
    const tenant = randomUUID();
    const processId = randomUUID();
    const author = randomUUID();
    await db.query("INSERT INTO tenants VALUES ($1)", [tenant]);
    await db.query("INSERT INTO impound_processes VALUES ($1, $2)", [tenant, processId]);
    await db.query("INSERT INTO users VALUES ($1, $2)", [tenant, author]);

    const previousRows = async () => ({
      tenants: (await db.query("SELECT * FROM tenants")).rows,
      processes: (await db.query("SELECT * FROM impound_processes")).rows,
      users: (await db.query("SELECT * FROM users")).rows,
    });
    const relation = async () => (await db.query<{ table_name: string | null }>(
      "SELECT to_regclass('reception_document_confirmations')::text AS table_name",
    )).rows[0]?.table_name;
    const before = await previousRows();
    assert.equal(await relation(), null);
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query(statements[0].text);
      for (const statement of body.slice(0, prefix)) await db.query(statement.text);
      await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      await db.query("ROLLBACK");
      assert.equal(await relation(), null, `tabela ausente após prefixo ${prefix}`);
      assert.deepEqual(await previousRows(), before, `dados anteriores após prefixo ${prefix}`);
    }

    await db.query(sql);
    assert.equal(await relation(), "reception_document_confirmations");
    assert.deepEqual(await previousRows(), before);
    const { rows: policies } = await db.query(`
      SELECT c.relrowsecurity, c.relforcerowsecurity, p.policyname, p.cmd, p.qual, p.with_check
      FROM pg_class c
      JOIN pg_policies p ON p.schemaname = $1 AND p.tablename = c.relname
      WHERE c.oid = 'reception_document_confirmations'::regclass
    `, [schema]);
    const tenantPredicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(policies, [{
      relrowsecurity: true,
      relforcerowsecurity: true,
      policyname: "reception_document_confirmations_tenant_isolation",
      cmd: "ALL",
      qual: tenantPredicate,
      with_check: tenantPredicate,
    }]);

    await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    const insert = `
      INSERT INTO reception_document_confirmations (
        tenant_id, process_id, checked_by, checked_at, version, crlv_paper, trv_paper, crlv_present, trv_present
      ) VALUES ($1, $2, $3, now(), $4, true, false, $5, false)
    `;
    await assert.rejects(db.query(insert, [tenant, processId, author, 0, true]), {
      code: "23514", constraint: "reception_document_confirmations_version_ck",
    });
    await assert.rejects(db.query(insert, [tenant, processId, author, 1, false]), {
      code: "23514", constraint: "reception_document_confirmations_paper_ck",
    });
    const inserted = await db.query(insert, [tenant, processId, author, 1, true]);
    assert.equal(inserted.rowCount, 1);
  } finally {
    try {
      await db.query("ROLLBACK");
      await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await db.end();
    }
  }
});
