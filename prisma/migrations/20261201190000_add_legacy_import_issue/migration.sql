-- B-LEG-M14-06 — área de espera: aditiva, tenant-first, sem payload pessoal.
BEGIN;

CREATE TABLE "legacy_import_issues" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "import_batch_id" UUID NOT NULL,
  "source_table" TEXT NOT NULL,
  "source_key_ref" TEXT NOT NULL,
  "issue_code" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'open',
  "reason" TEXT NOT NULL,
  "resolution_note" TEXT,
  "resolved_by" UUID,
  "resolved_at" TIMESTAMPTZ(6),
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legacy_import_issues_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (
    'DATE_IMPOSSIBLE', 'TEST_ROW', 'NO_EXIT_DATE', 'AMBIGUOUS_OPEN_STATE', 'MISSING_MEDIA',
    'ORPHAN_PARENT', 'UNKNOWN_CODE', 'DUPLICATE_PERSON', 'CREDENTIAL_REMOVED', 'MONEY_UNEXPLAINED'
  )),
  CONSTRAINT "legacy_import_issues_severity_check" CHECK ("severity" IN ('blocking', 'review', 'info')),
  CONSTRAINT "legacy_import_issues_money_blocking_check" CHECK (
    "issue_code" <> 'MONEY_UNEXPLAINED' OR "severity" = 'blocking'
  ),
  CONSTRAINT "legacy_import_issues_money_not_accepted_check" CHECK (
    "issue_code" <> 'MONEY_UNEXPLAINED' OR "state" <> 'accepted'
  ),
  CONSTRAINT "legacy_import_issues_state_check" CHECK ("state" IN ('open', 'resolved', 'accepted', 'promoted')),
  CONSTRAINT "legacy_import_issues_resolution_check" CHECK (
    ("state" = 'open' AND "resolution_note" IS NULL AND "resolved_by" IS NULL AND "resolved_at" IS NULL)
    OR
    ("state" <> 'open' AND "resolution_note" IS NOT NULL AND length(btrim("resolution_note")) > 0 AND "resolved_by" IS NOT NULL AND "resolved_at" IS NOT NULL)
  ),
  CONSTRAINT "legacy_import_issues_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "legacy_import_issues_batch_fkey" FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "legacy_import_issues_resolver_fkey" FOREIGN KEY ("tenant_id", "resolved_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "legacy_import_issues_tenant_id_id_key"
  ON "legacy_import_issues"("tenant_id", "id");
CREATE UNIQUE INDEX "legacy_import_issues_origin_code_key"
  ON "legacy_import_issues"("tenant_id", "import_batch_id", "source_table", "source_key_ref", "issue_code");
CREATE INDEX "legacy_import_issues_tenant_batch_state_idx"
  ON "legacy_import_issues"("tenant_id", "import_batch_id", "state");
CREATE INDEX "legacy_import_issues_tenant_severity_state_idx"
  ON "legacy_import_issues"("tenant_id", "severity", "state");
CREATE INDEX "legacy_import_issues_tenant_code_created_idx"
  ON "legacy_import_issues"("tenant_id", "issue_code", "created_at");

ALTER TABLE "legacy_import_issues" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_import_issues" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_import_issues_tenant_isolation" ON "legacy_import_issues"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

INSERT INTO permissions (key, description) VALUES
  ('legacy_import:read', 'Consultar lotes e pendências da migração da própria organização.'),
  ('legacy_import:hold_resolve', 'Decidir pendências da migração da própria organização com motivo e auditoria.'),
  ('legacy_import:read_holds', 'Acessar a tela da área de espera da migração.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE
   (p.key IN ('legacy_import:read', 'legacy_import:read_holds') AND r.key IN ('tenant_admin', 'finance')) OR
   (p.key = 'legacy_import:hold_resolve' AND r.key = 'tenant_admin')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
