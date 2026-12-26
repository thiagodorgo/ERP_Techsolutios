import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = "prisma/migrations/20261227153000_b_leg_m13_04_billing_report_indexes/migration.sql";
test("F1: migração cria índices de recorte dentro de transação", () => {
  const sql = readFileSync(migration, "utf8");
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /CREATE INDEX "process_charges_tenant_settled_process_idx"[\s\S]*?\("tenant_id", "settled_at", "process_id"\)[\s\S]*?WHERE "settled_at" IS NOT NULL;/);
  assert.match(sql, /CREATE INDEX "process_charges_tenant_kind_ref_process_idx"[\s\S]*?\("tenant_id", "kind", "ref_date", "process_id"\)[\s\S]*?WHERE "ref_date" IS NOT NULL AND "kind" IN \('DAILY', 'ADJUSTMENT'\);/);
  assert.match(sql, /COMMIT;/);
});
