BEGIN;
CREATE INDEX "process_charges_tenant_settled_process_idx" ON "process_charges" ("tenant_id", "settled_at", "process_id") WHERE "settled_at" IS NOT NULL;
CREATE INDEX "process_charges_tenant_kind_ref_process_idx" ON "process_charges" ("tenant_id", "kind", "ref_date", "process_id") WHERE "ref_date" IS NOT NULL AND "kind" IN ('DAILY', 'ADJUSTMENT');
COMMIT;
