import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20261211150000_m03_03c_entry_composition";
const sql = readFileSync(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
const statements = splitStatements(sql);
const connectionString = process.env.DATABASE_URL;

test("charging-entry-migration-drill-db", async (t) => {
  assert.equal(statements[0]?.code, "BEGIN"); assert.equal(statements.at(-1)?.code, "COMMIT");
  for (const literal of [
    "PRIMARY KEY (tenant_id, actor_user_id, client_action_id)",
    "UNIQUE (tenant_id, process_id)",
    "charge_entry_receipts_exemption_check",
    "CREATE TRIGGER \"charge_entry_receipts_immutable\"",
  ]) assert.equal(sql.split(literal).length - 1, 1, literal);
  if (!connectionString) return t.skip("PostgreSQL fixture required");
  const client = new pg.Client({ connectionString }); await client.connect();
  try {
    const constraints = await client.query<{ name: string; definition: string }>(
      "SELECT conname name, pg_get_constraintdef(oid) definition FROM pg_constraint WHERE conrelid='charge_entry_receipts'::regclass ORDER BY conname",
    );
    assert.deepEqual(constraints.rows, [
      { name: "charge_entry_receipts_actor_fkey", definition: "FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT" },
      { name: "charge_entry_receipts_exemption_check", definition: "CHECK (((exempt AND ((char_length(exemption_reason) >= 5) AND (char_length(exemption_reason) <= 500))) OR ((NOT exempt) AND (exemption_reason IS NULL))))" },
      { name: "charge_entry_receipts_exemption_shape", definition: "CHECK (((exempt AND (exemption_reason IS NOT NULL) AND ((char_length(exemption_reason) >= 5) AND (char_length(exemption_reason) <= 500))) OR ((NOT exempt) AND (exemption_reason IS NULL))))" },
      { name: "charge_entry_receipts_pkey", definition: "PRIMARY KEY (tenant_id, actor_user_id, client_action_id)" },
      { name: "charge_entry_receipts_process_fkey", definition: "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON DELETE RESTRICT" },
      { name: "charge_entry_receipts_result_ids_check", definition: "CHECK ((jsonb_typeof(result_charge_ids) = 'array'::text))" },
      { name: "charge_entry_receipts_tenant_fkey", definition: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT" },
      { name: "charge_entry_receipts_tenant_process_key", definition: "UNIQUE (tenant_id, process_id)" },
    ]);
    const indexes = await client.query<{ indexname: string; indexdef: string }>("SELECT indexname,indexdef FROM pg_indexes WHERE tablename='charge_entry_receipts' ORDER BY indexname");
    assert.deepEqual(indexes.rows, [
      { indexname: "charge_entry_receipts_pkey", indexdef: "CREATE UNIQUE INDEX charge_entry_receipts_pkey ON public.charge_entry_receipts USING btree (tenant_id, actor_user_id, client_action_id)" },
      { indexname: "charge_entry_receipts_tenant_process_key", indexdef: "CREATE UNIQUE INDEX charge_entry_receipts_tenant_process_key ON public.charge_entry_receipts USING btree (tenant_id, process_id)" },
    ]);
    const trigger = await client.query<{ name: string; definition: string }>("SELECT tgname name,pg_get_triggerdef(oid) definition FROM pg_trigger WHERE tgrelid='charge_entry_receipts'::regclass AND NOT tgisinternal");
    assert.deepEqual(trigger.rows, [{ name: "charge_entry_receipts_immutable", definition: "CREATE TRIGGER charge_entry_receipts_immutable BEFORE DELETE OR UPDATE ON public.charge_entry_receipts FOR EACH ROW EXECUTE FUNCTION charge_entry_receipts_immutable()" }]);
  } finally { await client.end(); }
});
