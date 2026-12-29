import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databaseUrl = process.env.DATABASE_URL;

test("T-REISSUE-DDL · 141200 reverte prefixos, restaura as guardas e preserva baixas gravadas", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const [migration, previousSettlement, previousAllocation] = await Promise.all([
    "20270110141200_payout_reservation_reissue",
    "20270110135700_leg_m05_03_payout_settlement",
    "20270110134600_leg_m05_02_payout_allocation",
  ].map(name => readFile(new URL(name + "/migration.sql", migrations), "utf8")));
  const marker = "-- ROLLBACK (before use; aborts if cancellation history exists).\n";
  const [up, commentedDown] = migration!.split(marker);
  assert.ok(up && commentedDown);
  const statements = splitStatements(up);
  assert.equal(statements[0]?.text, "BEGIN");
  assert.equal(statements.at(-1)?.text, "COMMIT");
  const down = commentedDown.replace(/^-- ?/gm, "");
  const balance = splitStatements(previousAllocation!).find(s => s.text.startsWith('CREATE FUNCTION "payout_charge_assert_balance"'));
  const guard = splitStatements(previousSettlement!).find(s => s.text.startsWith("CREATE OR REPLACE FUNCTION payout_preserve_ledger_history"));
  assert.ok(balance && guard);

  const client = new Client({ connectionString: databaseUrl });
  const schema = "reissue_" + randomUUID().replaceAll("-", "");
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE payout_charges (id uuid, tenant_id uuid, intent_id uuid, process_id uuid, status text);
      CREATE TABLE payout_allocations (id uuid, tenant_id uuid, charge_id uuid, intent_id uuid, process_id uuid, status text);
      CREATE TABLE payout_holds (id uuid, tenant_id uuid, charge_id uuid, intent_id uuid, process_id uuid, status text);
      CREATE TABLE impound_payment_intents (
        id uuid, tenant_id uuid, process_id uuid, status text, cancel_reason text,
        paid_amount numeric DEFAULT 0, applied_amount numeric DEFAULT 0,
        held_amount numeric DEFAULT 0, refunded_amount numeric DEFAULT 0
      );
      CREATE TABLE impound_payment_receipts (tenant_id uuid, intent_id uuid);
      CREATE TABLE impound_payment_ledgers (tenant_id uuid, intent_id uuid, status text);
      CREATE TABLE payout_settlements (tenant_id uuid, allocation_id uuid);
    `);
    await client.query(balance.text);
    await client.query(guard.text);
    await client.query(`
      CREATE TRIGGER charge_history BEFORE INSERT OR UPDATE OR DELETE ON payout_charges
        FOR EACH ROW EXECUTE FUNCTION payout_preserve_ledger_history();
      CREATE TRIGGER part_history BEFORE INSERT OR UPDATE OR DELETE ON payout_allocations
        FOR EACH ROW EXECUTE FUNCTION payout_preserve_ledger_history();
    `);
    const tenant = randomUUID();
    const intent = randomUUID();
    const process = randomUUID();
    const charge = randomUUID();
    const actor = randomUUID();
    await client.query("INSERT INTO impound_payment_intents (id, tenant_id, process_id, status, cancel_reason) VALUES ($1,$2,$3,'cancel_requested','cancel')", [intent, tenant, process]);
    await client.query("INSERT INTO payout_charges VALUES ($1,$2,$3,$4,'CALCULATED')", [charge, tenant, intent, process]);
    await client.query("UPDATE payout_charges SET status = 'SENT' WHERE id = $1", [charge]);

    async function snapshot() {
      const { rows } = await client.query(`
        SELECT
          (SELECT jsonb_agg(pg_get_functiondef(oid) ORDER BY proname)
           FROM pg_proc WHERE pronamespace = current_schema()::regnamespace) AS functions,
          (SELECT jsonb_agg(pg_get_triggerdef(oid) ORDER BY tgname)
           FROM pg_trigger WHERE tgrelid IN ('payout_holds'::regclass, 'payout_charges'::regclass,
             'payout_allocations'::regclass, 'impound_payment_intents'::regclass)) AS triggers,
          (SELECT pg_get_constraintdef(oid) FROM pg_constraint
           WHERE conrelid = 'payout_charges'::regclass AND conname = 'payout_charges_cancellation_audit_check') AS audit,
          (SELECT to_jsonb(c) FROM payout_charges c) AS charge,
          (SELECT to_jsonb(i) FROM impound_payment_intents i) AS intent
      `);
      return rows[0];
    }
    const original = await snapshot();
    const ddl = statements.slice(1, -1);
    for (let count = 1; count <= ddl.length; count++) {
      await client.query("BEGIN");
      for (const { text } of ddl.slice(0, count)) await client.query(text);
      await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
      await client.query("ROLLBACK");
      assert.deepEqual(await snapshot(), original, `volta do prefixo ${count}`);
    }

    await client.query(up);
    const installed = await snapshot();
    assert.equal(installed.charge.status, "SENT");
    assert.equal(installed.charge.cancelled_at, null);
    assert.equal(installed.intent.cancelled_in_xact, null);
    assert.match(installed.audit, /cancelled_by IS NOT NULL/);
    await client.query(down);
    assert.deepEqual(await snapshot(), original);
    await client.query(up);
    assert.deepEqual(await snapshot(), installed);

    const cancelIntent = () => client.query("UPDATE impound_payment_intents SET status = 'cancelled' WHERE id = $1", [intent]);
    const cancelCharge = () => client.query(`UPDATE payout_charges
      SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = $2, cancel_reason = 'reissue' WHERE id = $1`, [charge, actor]);

    await client.query("BEGIN");
    await cancelIntent();
    await client.query("COMMIT");
    await assert.rejects(cancelCharge(), { code: "23514", message: "payout_reissue_reservation_not_cancellable" });
    // Uma atualização posterior da intenção cancelada não equivale à transição no mesmo commit.
    await client.query("BEGIN");
    await cancelIntent();
    await assert.rejects(cancelCharge(), { code: "23514", message: "payout_reissue_reservation_not_cancellable" });
    await client.query("ROLLBACK");

    const part = randomUUID();
    const changePart = (status: string) => client.query("UPDATE payout_allocations SET status = $2 WHERE id = $1", [part, status]);
    await client.query("INSERT INTO payout_allocations VALUES ($1,$2,$3,$4,$5,'CALCULATED')", [part, tenant, charge, intent, process]);
    await changePart("SENT");

    await client.query("UPDATE impound_payment_intents SET status = 'cancel_requested' WHERE id = $1", [intent]);
    await client.query("BEGIN");
    await cancelIntent();
    await client.query("INSERT INTO impound_payment_ledgers VALUES ($1,$2,'SETTLED')", [tenant, intent]);
    await assert.rejects(cancelCharge(), { code: "23514", message: "payout_reissue_reservation_not_cancellable" });
    await client.query("ROLLBACK");

    await client.query("BEGIN");
    await cancelIntent();
    await client.query("INSERT INTO payout_settlements VALUES ($1,$2)", [tenant, part]);
    await changePart("SETTLED");
    await assert.rejects(changePart("CANCELLED"), { code: "23514", message: "payout_ledger_status_transition_invalid" });
    await client.query("ROLLBACK");

    await client.query("BEGIN");
    await cancelIntent();
    await client.query("INSERT INTO payout_settlements VALUES ($1,$2)", [tenant, part]);
    await assert.rejects(cancelCharge(), { code: "23514", message: "payout_reissue_reservation_not_cancellable" });
    await client.query("ROLLBACK");


    await client.query("BEGIN");
    await cancelIntent();
    await cancelCharge();
    await changePart("CANCELLED");
    await client.query("COMMIT");
    assert.equal((await snapshot()).charge.cancelled_by, actor);
    await assert.rejects(client.query(down), { code: "23514", message: "payout_reissue_rollback_would_remove_history" });
    await client.query("ROLLBACK");
    assert.equal((await snapshot()).charge.status, "CANCELLED");

  } finally {
    try {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  }
});
