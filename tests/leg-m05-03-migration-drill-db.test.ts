import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = new URL("../prisma/migrations/20270110074000_m05_03_receipt/migration.sql", import.meta.url);
const tables = ["duplicate_payment_refund_cases", "payout_obligation_receipts"];
const databaseUrl = process.env.DATABASE_URL;

test("T-23 F1 · 135700 reverte cada prefixo e preserva a definição efetiva da liquidação", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const sql = await readFile(new URL(
    "../prisma/migrations/20270110135700_leg_m05_03_payout_settlement/migration.sql", import.meta.url,
  ), "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0]?.text, "BEGIN");
  assert.equal(statements.at(-1)?.text, "COMMIT");
  const body = statements.slice(1, -1);
  const client = new Client({ connectionString: databaseUrl });
  const schema = `settlement_${randomUUID().replaceAll("-", "")}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE payout_allocations (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE payout_obligation_receipts (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id));
      CREATE FUNCTION payout_preserve_ledger_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NEW; END; $$;
    `);
    const legacy = { tenant_id: randomUUID(), id: randomUUID() };
    await client.query("INSERT INTO payout_allocations VALUES ($1, $2)", [legacy.tenant_id, legacy.id]);
    const snapshot = async () => {
      const { rows } = await client.query(`
        SELECT to_regclass('payout_settlements')::text AS table_name,
          pg_get_functiondef('payout_preserve_ledger_history()'::regprocedure) AS function_definition,
          (SELECT jsonb_agg(to_jsonb(a)) FROM payout_allocations a) AS allocations
      `);
      return rows[0];
    };
    const before = await snapshot();
    assert.deepEqual(before.allocations, [legacy]);
    for (let count = 1; count <= body.length; count++) {
      await client.query("BEGIN");
      for (const statement of body.slice(0, count)) await client.query(statement.text);
      assert.equal((await snapshot()).table_name, "payout_settlements");
      await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
      await client.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `prefixo ${count}`);
    }
    await client.query(sql);
    assert.deepEqual((await snapshot()).allocations, [legacy]);

    const indexes = await client.query(`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = $1 AND tablename = 'payout_settlements' ORDER BY indexname
    `, [schema]);
    assert.deepEqual(indexes.rows.map(({ indexname, indexdef }) =>
      [indexname, indexdef.replaceAll(`${schema}.`, "").replace(/\s+/g, " ").trim()]), [
      ["payout_settlement_credit_unique", "CREATE UNIQUE INDEX payout_settlement_credit_unique ON payout_settlements USING btree (tenant_id, credit_ref)"],
      ["payout_settlement_part_unique", "CREATE UNIQUE INDEX payout_settlement_part_unique ON payout_settlements USING btree (tenant_id, allocation_id)"],
      ["payout_settlements_pkey", "CREATE UNIQUE INDEX payout_settlements_pkey ON payout_settlements USING btree (id)"],
    ]);
    const constraints = await client.query(`
      SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'payout_settlements'::regclass AND contype = 'f' ORDER BY conname
    `);
    assert.deepEqual(constraints.rows, [
      { conname: "payout_settlement_allocation_fk", definition: "FOREIGN KEY (tenant_id, allocation_id) REFERENCES payout_allocations(tenant_id, id) ON DELETE RESTRICT" },
      { conname: "payout_settlement_receipt_fk", definition: "FOREIGN KEY (tenant_id, receipt_id) REFERENCES payout_obligation_receipts(tenant_id, id) ON DELETE RESTRICT" },
    ]);
    const { rows: policies } = await client.query(`
      SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname,
        pg_get_expr(p.polqual, p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
      FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
      WHERE c.oid = 'payout_settlements'::regclass
    `);
    const expr = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(policies, [{
      relrowsecurity: true, relforcerowsecurity: true, polname: "payout_settlements_tenant",
      using_expr: expr, check_expr: expr,
    }]);
    const { rows: triggers } = await client.query(`
      SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid = 'payout_settlements'::regclass AND NOT tgisinternal ORDER BY tgname
    `);
    assert.deepEqual(triggers.map(({ tgname, definition }) => [tgname, definition.replaceAll(`${schema}.`, "")]), [
      ["payout_settlement_apply_part", "CREATE TRIGGER payout_settlement_apply_part AFTER INSERT ON payout_settlements FOR EACH ROW EXECUTE FUNCTION payout_settlement_apply_part()"],
      ["payout_settlement_preserve_history", "CREATE TRIGGER payout_settlement_preserve_history BEFORE DELETE OR UPDATE ON payout_settlements FOR EACH ROW EXECUTE FUNCTION payout_settlement_preserve_history()"],
    ]);
  } finally {
    try {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  }
});

test("T-23 20270110074000_m05_03_receipt: prefixos, reaplicação, catálogo e predicado PRIMARY", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const sql = await readFile(migration, "utf8");
  const body = splitStatements(sql).slice(1, -1);
  const client = new Client({ connectionString: databaseUrl });
  const schema = `receipt_${randomUUID().replaceAll("-", "")}`;
  const tenant = randomUUID();
  const yard = randomUUID();
  const process = randomUUID();
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE yards (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE impound_processes (tenant_id uuid, id uuid, yard_id uuid, PRIMARY KEY (tenant_id, id));
    `);
    await client.query("INSERT INTO tenants VALUES ($1)", [tenant]);
    await client.query("INSERT INTO yards VALUES ($1, $2)", [tenant, yard]);
    await client.query("INSERT INTO impound_processes VALUES ($1, $2, $3)", [tenant, process, yard]);
    await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);

    const objects = () => client.query(
      "SELECT relname FROM pg_class WHERE relnamespace = $1::regnamespace AND relname = ANY($2) ORDER BY relname",
      [schema, tables],
    );
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await client.query("BEGIN");
      for (const statement of body.slice(0, prefix)) await client.query(statement.text);
      const visible = (await objects()).rows.map((row) => row.relname);
      const expected = tables.filter((table) =>
        body.slice(0, prefix).some((statement) => statement.text.startsWith(`CREATE TABLE ${table} (`)));
      assert.deepEqual(visible, expected, `estado intermediário do prefixo ${prefix}`);
      await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
      await client.query("ROLLBACK");
      assert.deepEqual((await objects()).rows, [], `rollback do prefixo ${prefix}`);
      assert.deepEqual((await client.query("SELECT id, yard_id FROM impound_processes")).rows, [{ id: process, yard_id: yard }]);
    }

    const insertPrimary = (ref: string) => client.query(`
      INSERT INTO payout_obligation_receipts (
        tenant_id, yard_id, process_id, obligation_key, channel, payment_ref, kind, payout,
        expected_cents, accumulated_cents, currency, confirmed_at, evidence_ref, recipient_credits
      ) VALUES ($1,$2,$3,'acervo:titulo','NEW',$4,'PRIMARY','HELD',100,100,'BRL',
        '2026-12-28T12:00:00Z','fixture','[]'::jsonb)
    `, [tenant, yard, process, ref]);

    // M54: muda só o predicado na aplicação isolada. O mesmo par deixa de ser recusado.
    const mutant = body.find((statement) => statement.text.includes("CREATE UNIQUE INDEX payout_obligation_receipt_primary_partial"));
    assert.ok(mutant);
    const changedIndex = mutant.text.replace("WHERE kind = 'PRIMARY'", "WHERE kind = 'DUPLICATE_HELD'");
    assert.notEqual(changedIndex, mutant.text);
    await client.query("BEGIN");
    for (const statement of body) await client.query(statement === mutant ? changedIndex : statement.text);
    await insertPrimary("one");
    await insertPrimary("two");
    assert.equal((await client.query("SELECT id FROM payout_obligation_receipts")).rowCount, 2);
    await client.query("ROLLBACK");

    await client.query(sql);
    assert.deepEqual((await objects()).rows.map((row) => row.relname), tables);
    const indexes = await client.query(`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = $1 AND tablename = ANY($2) ORDER BY indexname
    `, [schema, tables]);
    assert.deepEqual(indexes.rows.map(({ indexname, indexdef }) => [
      indexname, indexdef.replaceAll(`${schema}.`, "").replace(/\s+/g, " ").trim(),
    ]), [
      ["duplicate_payment_case_receipt_key", "CREATE UNIQUE INDEX duplicate_payment_case_receipt_key ON duplicate_payment_refund_cases USING btree (tenant_id, receipt_id)"],
      ["duplicate_payment_refund_cases_pkey", "CREATE UNIQUE INDEX duplicate_payment_refund_cases_pkey ON duplicate_payment_refund_cases USING btree (id)"],
      ["payout_obligation_receipt_primary_partial", "CREATE UNIQUE INDEX payout_obligation_receipt_primary_partial ON payout_obligation_receipts USING btree (tenant_id, obligation_key) WHERE (kind = 'PRIMARY'::text)"],
      ["payout_obligation_receipts_pkey", "CREATE UNIQUE INDEX payout_obligation_receipts_pkey ON payout_obligation_receipts USING btree (id)"],
      ["payout_receipt_idempotency_key", "CREATE UNIQUE INDEX payout_receipt_idempotency_key ON payout_obligation_receipts USING btree (tenant_id, channel, payment_ref)"],
      ["payout_receipt_tenant_id_key", "CREATE UNIQUE INDEX payout_receipt_tenant_id_key ON payout_obligation_receipts USING btree (tenant_id, id)"],
    ]);
    const constraints = await client.query(`
      SELECT conname, contype, convalidated FROM pg_constraint
      WHERE connamespace = $1::regnamespace AND conrelid IN (
        'payout_obligation_receipts'::regclass, 'duplicate_payment_refund_cases'::regclass
      ) AND contype IN ('c', 'f') ORDER BY conname
    `, [schema]);
    assert.deepEqual(constraints.rows.map((row) => [row.conname, row.contype, row.convalidated]), [
      ["duplicate_payment_case_receipt_fk", "f", true],
      ["duplicate_payment_case_status_check", "c", true],
      ["payout_receipt_evidence_check", "c", true],
      ["payout_receipt_key_check", "c", true],
      ["payout_receipt_payout_check", "c", true],
      ["payout_receipt_process_fk", "f", true],
      ["payout_receipt_tenant_fk", "f", true],
      ["payout_receipt_yard_fk", "f", true],
    ]);
    const policies = await client.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, p.polname,
        pg_get_expr(p.polqual, p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
      FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
      WHERE c.relnamespace = $1::regnamespace AND c.relname = ANY($2) ORDER BY c.relname
    `, [schema, tables]);
    const expression = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(policies.rows, tables.map((table) => ({
      relname: table, relrowsecurity: true, relforcerowsecurity: true, polname: `${table}_tenant`,
      using_expr: expression, check_expr: expression,
    })));
    const triggers = await client.query(`
      SELECT tgname, tgdeferrable, tginitdeferred FROM pg_trigger
      WHERE tgrelid IN ('payout_obligation_receipts'::regclass, 'duplicate_payment_refund_cases'::regclass)
        AND NOT tgisinternal ORDER BY tgname
    `);
    assert.deepEqual(triggers.rows.map((row) => [row.tgname, row.tgdeferrable, row.tginitdeferred]), [
      ["payout_case_history_immutable", false, false],
      ["payout_case_requires_duplicate", true, true],
      ["payout_receipt_history_immutable", false, false],
      ["payout_receipt_requires_case", true, true],
    ]);

    await insertPrimary("one");
    await assert.rejects(insertPrimary("two"), { code: "23505", constraint: "payout_obligation_receipt_primary_partial" });
    await assert.rejects(client.query("UPDATE payout_obligation_receipts SET payout = 'RELEASABLE'"), { code: "23514" });
    assert.equal((await client.query("SELECT id FROM payout_obligation_receipts")).rowCount, 1);
  } finally {
    try {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  }
});
