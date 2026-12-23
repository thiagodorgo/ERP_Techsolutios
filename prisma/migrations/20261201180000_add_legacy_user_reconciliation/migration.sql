-- B-LEG-M11-02 — estado de reconciliação de usuários antigos. Somente aditiva, tenant-first,
-- sem credencial, sessão ou grant. Rollback manual destrutivo somente antes de carga autorizada:
-- DROP TABLE legacy_user_reconciliations, com autorização explícita.
BEGIN;

CREATE TABLE "legacy_user_reconciliations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "source_system" TEXT NOT NULL,
  "source_table" TEXT NOT NULL,
  "source_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "next_action" TEXT NOT NULL,
  "normalized_email" TEXT,
  "last_activity_at" TIMESTAMPTZ(6),
  "activity_source_ref" TEXT,
  "cutoff_at" TIMESTAMPTZ(6) NOT NULL,
  "business_timezone" TEXT NOT NULL,
  "organization_mapping_version" TEXT,
  "historical_record_id" UUID NOT NULL,
  "user_id" UUID,
  "import_batch_id" UUID NOT NULL,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "legacy_user_reconciliations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legacy_user_reconciliations_source_chk" CHECK (char_length(btrim("source_system")) BETWEEN 1 AND 100 AND char_length(btrim("source_table")) BETWEEN 1 AND 100 AND char_length("source_key") BETWEEN 1 AND 512),
  CONSTRAINT "legacy_user_reconciliations_status_chk" CHECK ("status" IN ('awaiting_invitation','blocked_historical','identity_pending','permission_pending','scope_pending','authority_review')),
  CONSTRAINT "legacy_user_reconciliations_text_chk" CHECK (char_length(btrim("reason")) > 0 AND char_length(btrim("next_action")) > 0 AND char_length(btrim("business_timezone")) > 0 AND ("activity_source_ref" IS NULL OR char_length(btrim("activity_source_ref")) > 0)),
  CONSTRAINT "legacy_user_reconciliations_activity_proof_chk" CHECK (("last_activity_at" IS NULL) = ("activity_source_ref" IS NULL)),
  CONSTRAINT "legacy_user_reconciliations_user_status_chk" CHECK (("status" = 'awaiting_invitation') = ("user_id" IS NOT NULL))
);

CREATE UNIQUE INDEX "legacy_user_reconciliations_tenant_id_id_key" ON "legacy_user_reconciliations"("tenant_id","id");
CREATE UNIQUE INDEX "legacy_user_reconciliations_origin_key" ON "legacy_user_reconciliations"("tenant_id","source_system","source_table","source_key");
CREATE INDEX "legacy_user_reconciliations_tenant_id_status_created_at_idx" ON "legacy_user_reconciliations"("tenant_id","status","created_at");
CREATE INDEX "legacy_user_reconciliations_tenant_id_user_id_idx" ON "legacy_user_reconciliations"("tenant_id","user_id");
CREATE INDEX "legacy_user_reconciliations_tenant_id_historical_record_id_idx" ON "legacy_user_reconciliations"("tenant_id","historical_record_id");
CREATE INDEX "legacy_user_reconciliations_tenant_id_import_batch_id_idx" ON "legacy_user_reconciliations"("tenant_id","import_batch_id");

ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_tenant_id_historical_record_id_fkey" FOREIGN KEY ("tenant_id","historical_record_id") REFERENCES "historical_records"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id","user_id") REFERENCES "users"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_user_reconciliations" ADD CONSTRAINT "legacy_user_reconciliations_tenant_id_import_batch_id_fkey" FOREIGN KEY ("tenant_id","import_batch_id") REFERENCES "legacy_import_batches"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_user_reconciliations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_user_reconciliations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_user_reconciliations_tenant_isolation" ON "legacy_user_reconciliations"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description)
VALUES ('legacy_archive:read', 'Consultar resumos tenant-scoped do arquivo histórico legado.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'legacy_archive:read'
   AND r.key IN ('super_admin', 'tenant_admin', 'auditor')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
