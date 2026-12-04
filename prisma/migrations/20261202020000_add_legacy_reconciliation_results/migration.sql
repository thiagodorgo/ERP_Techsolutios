-- B-LEG-M14-09 — resultado agregado da reconciliação, tenant-first e sem payload de origem.
BEGIN;

CREATE TABLE "legacy_reconciliation_results" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "import_batch_id" UUID NOT NULL,
  "report_version" TEXT NOT NULL,
  "dimension" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "integrity_sha256" TEXT NOT NULL,
  "generated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legacy_reconciliation_results_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legacy_reconciliation_results_dimension_check" CHECK ("dimension" IN ('counts', 'money', 'fiscal', 'media', 'parity')),
  CONSTRAINT "legacy_reconciliation_results_status_check" CHECK ("status" IN ('ready', 'blocked')),
  CONSTRAINT "legacy_reconciliation_results_sha_check" CHECK ("integrity_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "legacy_reconciliation_results_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "legacy_reconciliation_results_batch_fkey" FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "legacy_reconciliation_results_tenant_id_id_key"
  ON "legacy_reconciliation_results"("tenant_id", "id");
CREATE UNIQUE INDEX "legacy_reconciliation_results_batch_dimension_key"
  ON "legacy_reconciliation_results"("tenant_id", "import_batch_id", "report_version", "dimension");
CREATE INDEX "legacy_reconciliation_results_tenant_batch_status_idx"
  ON "legacy_reconciliation_results"("tenant_id", "import_batch_id", "status");
CREATE INDEX "legacy_reconciliation_results_tenant_created_idx"
  ON "legacy_reconciliation_results"("tenant_id", "created_at");

ALTER TABLE "legacy_reconciliation_results" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_reconciliation_results" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_reconciliation_results_tenant_isolation" ON "legacy_reconciliation_results"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

INSERT INTO permissions (key, description) VALUES
  ('legacy_import:read_reconciliation', 'Acessar o relatório agregado de reconciliação da migração.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'legacy_import:read_reconciliation'
   AND r.key IN ('tenant_admin', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
