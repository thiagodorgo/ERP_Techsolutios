BEGIN;
CREATE INDEX "process_charges_tenant_settled_process_idx" ON "process_charges" ("tenant_id", "settled_at", "process_id") WHERE "settled_at" IS NOT NULL;
CREATE INDEX "process_charges_tenant_kind_ref_process_idx" ON "process_charges" ("tenant_id", "kind", "ref_date", "process_id") WHERE "ref_date" IS NOT NULL AND "kind" IN ('DAILY', 'ADJUSTMENT');
CREATE INDEX "impound_manual_settlements_tenant_paid_process_idx" ON "impound_manual_settlements" ("tenant_id", "paid_at", "process_id");
CREATE INDEX "impound_settlement_reversals_tenant_occurred_settlement_idx" ON "impound_settlement_reversals" ("tenant_id", "occurred_at", "settlement_id");
COMMIT;
