BEGIN;

CREATE TABLE "cash_out_requests" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "cash_session_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "destination" VARCHAR(200) NOT NULL,
  "responsible_name" VARCHAR(120),
  "description" VARCHAR(200),
  "status" TEXT NOT NULL,
  "requested_by" UUID NOT NULL,
  "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approved_by" UUID,
  "approved_at" TIMESTAMPTZ,
  "reject_reason" VARCHAR(500),
  "entry_id" UUID,
  "receipt_id" UUID,
  "client_action_id" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ,
  CONSTRAINT "cash_out_requests_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "cash_out_requests_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "cash_out_requests_session_fkey" FOREIGN KEY ("tenant_id", "cash_session_id") REFERENCES "financial_cash_sessions" ("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "cash_out_requests_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards" ("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "cash_out_requests_entry_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "financial_entries" ("tenant_id", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "cash_out_requests_receipt_key" ON "cash_out_requests" ("receipt_id") WHERE "receipt_id" IS NOT NULL;
CREATE UNIQUE INDEX "cash_out_requests_entry_key" ON "cash_out_requests" ("tenant_id", "entry_id") WHERE "entry_id" IS NOT NULL;
CREATE UNIQUE INDEX "cash_out_requests_action_key" ON "cash_out_requests" ("tenant_id", "client_action_id") WHERE "client_action_id" IS NOT NULL AND "deleted_at" IS NULL;
CREATE INDEX "cash_out_requests_destination_day_idx" ON "cash_out_requests" ("tenant_id", "yard_id", "requested_at");
CREATE INDEX "cash_out_requests_paid_day_idx" ON "cash_out_requests" ("tenant_id", "yard_id", COALESCE("approved_at", "requested_at")) WHERE "status" = 'paid' AND "deleted_at" IS NULL;
ALTER TABLE "cash_out_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cash_out_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "cash_out_requests_tenant_isolation" ON "cash_out_requests"
  USING ("tenant_id"::text = current_setting('app.current_tenant_id', true))
  WITH CHECK ("tenant_id"::text = current_setting('app.current_tenant_id', true));

ALTER TABLE "financial_entries" ADD COLUMN "cash_out_request_id" UUID;
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_cash_out_request_fkey"
  FOREIGN KEY ("tenant_id", "cash_out_request_id") REFERENCES "cash_out_requests" ("tenant_id", "id") ON DELETE RESTRICT;
CREATE UNIQUE INDEX "financial_entries_cash_out_request_key" ON "financial_entries" ("tenant_id", "cash_out_request_id") WHERE "cash_out_request_id" IS NOT NULL;
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_cash_out_session_check"
  CHECK ("cash_out_request_id" IS NULL OR "cash_session_id" IS NOT NULL);

COMMIT;
