-- B-TRC-GUARDA-90 / mandato 37. Additive audit ledger only.
-- No change to telemetry, existing foreign keys or existing retention policies.
BEGIN;

CREATE TABLE "tracking_retention_runs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cutoff_at" TIMESTAMPTZ(6) NOT NULL,
  "retention_days" INTEGER NOT NULL DEFAULT 90,
  "batch_size" INTEGER NOT NULL,
  "deleted_receipt_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "deleted_position_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "retained_receipts" BIGINT NOT NULL DEFAULT 0,
  "retained_positions" BIGINT NOT NULL DEFAULT 0,
  CONSTRAINT "tracking_retention_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tracking_retention_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tracking_retention_runs_policy_check" CHECK (
    retention_days = 90 AND cutoff_at = created_at - INTERVAL '2160 hours'),
  CONSTRAINT "tracking_retention_runs_batch_check" CHECK (
    batch_size BETWEEN 1 AND 500
    AND cardinality(deleted_receipt_ids) <= batch_size
    AND cardinality(deleted_position_ids) <= batch_size),
  CONSTRAINT "tracking_retention_runs_retained_check" CHECK (
    retained_receipts >= 0 AND retained_positions >= 0)
);

CREATE UNIQUE INDEX "tracking_retention_runs_tenant_id_id_key"
  ON "tracking_retention_runs"("tenant_id", "id");
CREATE INDEX "tracking_retention_runs_tenant_id_created_at_idx"
  ON "tracking_retention_runs"("tenant_id", "created_at");

ALTER TABLE "tracking_retention_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tracking_retention_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tracking_retention_runs_tenant_isolation" ON "tracking_retention_runs"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
