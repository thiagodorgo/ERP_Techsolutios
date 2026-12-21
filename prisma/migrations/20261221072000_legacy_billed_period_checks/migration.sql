BEGIN;

CREATE TABLE "legacy_billed_period_checks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "impound_process_id" UUID NOT NULL,
  "seq" BIGINT GENERATED ALWAYS AS IDENTITY,
  "status" TEXT NOT NULL,
  "legacy_billed_through" DATE,
  "note" TEXT,
  "checked_by" UUID NOT NULL,
  "checked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legacy_billed_period_checks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legacy_billed_period_checks_status_check" CHECK ("status" IN ('confirmed', 'divergent')),
  CONSTRAINT "legacy_billed_period_checks_note_check" CHECK ("note" IS NULL OR char_length("note") <= 500),
  CONSTRAINT "legacy_billed_period_checks_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "legacy_billed_period_checks_tenant_id_seq_key" UNIQUE ("tenant_id", "seq"),
  CONSTRAINT "legacy_billed_period_checks_tenant_id_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "legacy_billed_period_checks_process_fkey" FOREIGN KEY ("tenant_id", "impound_process_id")
    REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "legacy_billed_period_checks_process_seq_idx"
  ON "legacy_billed_period_checks"("tenant_id", "impound_process_id", "seq" DESC);

ALTER TABLE "legacy_billed_period_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_billed_period_checks" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_billed_period_checks_tenant_isolation" ON "legacy_billed_period_checks"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
