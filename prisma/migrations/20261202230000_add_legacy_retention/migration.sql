-- B-LEG-M14-12 — política por anexo e ordem probatória de eliminação de temporários.
-- Migração aditiva; nenhum original ou registro histórico é removido.
BEGIN;

ALTER TABLE "historical_attachments"
  ADD COLUMN "retention_class" TEXT,
  ADD COLUMN "retention_policy_key" TEXT,
  ADD COLUMN "retention_expires_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "historical_attachments_retention_class_chk"
    CHECK ("retention_class" IS NULL OR "retention_class" IN ('fiscal', 'personal', 'technical')),
  ADD CONSTRAINT "historical_attachments_retention_policy_chk"
    CHECK (("retention_class" IS NULL) = ("retention_policy_key" IS NULL));

CREATE TABLE "legacy_retention_orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "policy_key" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'planned',
  "requested_by" UUID NOT NULL,
  "approved_by" UUID NOT NULL,
  "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "approved_at" TIMESTAMPTZ(6) NOT NULL,
  "executed_at" TIMESTAMPTZ(6),
  "manifest" JSONB NOT NULL,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "legacy_retention_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legacy_retention_orders_state_chk" CHECK ("state" IN ('planned', 'executed', 'failed')),
  CONSTRAINT "legacy_retention_orders_approval_chk" CHECK ("requested_by" <> "approved_by"),
  CONSTRAINT "legacy_retention_orders_manifest_chk" CHECK (jsonb_typeof("manifest") = 'array')
);

CREATE UNIQUE INDEX "legacy_retention_orders_tenant_id_id_key" ON "legacy_retention_orders"("tenant_id", "id");
CREATE INDEX "legacy_retention_orders_tenant_id_state_created_at_idx" ON "legacy_retention_orders"("tenant_id", "state", "created_at");
CREATE INDEX "legacy_retention_orders_tenant_id_policy_key_approved_at_idx" ON "legacy_retention_orders"("tenant_id", "policy_key", "approved_at");
ALTER TABLE "legacy_retention_orders" ADD CONSTRAINT "legacy_retention_orders_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_retention_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_retention_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_retention_orders_tenant_isolation" ON "legacy_retention_orders"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
