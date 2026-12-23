-- B-LEG-M07-01 — fundação fiscal versionada, aditiva e desligada por padrão.
-- Rollback manual (destrutivo, nunca automático): remover as três tabelas somente sem carga.

BEGIN;

CREATE TABLE "fiscal_service_classifications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID,
  "service_code" TEXT NOT NULL,
  "national_service_code" TEXT,
  "municipal_service_code" TEXT,
  "cnae_code" TEXT,
  "description" TEXT NOT NULL,
  "is_withheld" BOOLEAN NOT NULL DEFAULT false,
  "is_cte" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "effective_from" DATE,
  "effective_to" DATE,
  "approved_by" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_service_classifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_service_classifications_status_chk" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'RETIRED')),
  CONSTRAINT "fiscal_service_classifications_dates_chk" CHECK ("effective_to" IS NULL OR "effective_from" IS NULL OR "effective_to" > "effective_from"),
  CONSTRAINT "fiscal_service_classifications_approval_chk" CHECK (("status" = 'DRAFT' AND "approved_by" IS NULL AND "approved_at" IS NULL) OR ("status" <> 'DRAFT' AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL))
);

CREATE UNIQUE INDEX "fiscal_service_classifications_tenant_id_id_key" ON "fiscal_service_classifications"("tenant_id", "id");
CREATE INDEX "fiscal_service_classifications_tenant_branch_status_idx" ON "fiscal_service_classifications"("tenant_id", "branch_id", "status");
CREATE INDEX "fiscal_service_classifications_tenant_service_effective_idx" ON "fiscal_service_classifications"("tenant_id", "service_code", "effective_from");

ALTER TABLE "fiscal_service_classifications" ADD CONSTRAINT "fiscal_service_classifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_service_classifications" ADD CONSTRAINT "fiscal_service_classifications_tenant_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "fiscal_tax_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "economic_group_id" UUID,
  "yard_id" UUID,
  "supersedes_rule_id" UUID,
  "scope_type" TEXT NOT NULL,
  "tax_level" TEXT NOT NULL,
  "tax_code" TEXT NOT NULL,
  "rate_percent" DECIMAL(9,6) NOT NULL,
  "regime" TEXT NOT NULL,
  "incidence_municipality_code" TEXT,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "effective_from" DATE,
  "effective_to" DATE,
  "source" TEXT,
  "approved_by" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_tax_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_tax_rules_scope_chk" CHECK (("scope_type" = 'GROUP' AND "economic_group_id" IS NOT NULL AND "yard_id" IS NULL) OR ("scope_type" = 'YARD' AND "yard_id" IS NOT NULL)),
  CONSTRAINT "fiscal_tax_rules_level_chk" CHECK ("tax_level" IN ('MUNICIPAL', 'STATE', 'FEDERAL')),
  CONSTRAINT "fiscal_tax_rules_owner_chk" CHECK ("tax_level" = 'MUNICIPAL' OR "scope_type" = 'GROUP'),
  CONSTRAINT "fiscal_tax_rules_status_chk" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'RETIRED')),
  CONSTRAINT "fiscal_tax_rules_rate_chk" CHECK ("rate_percent" >= 0 AND "rate_percent" <= 100),
  CONSTRAINT "fiscal_tax_rules_dates_chk" CHECK ("effective_to" IS NULL OR "effective_from" IS NULL OR "effective_to" > "effective_from"),
  CONSTRAINT "fiscal_tax_rules_approval_chk" CHECK (("status" = 'DRAFT' AND "approved_by" IS NULL AND "approved_at" IS NULL) OR ("status" <> 'DRAFT' AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL))
);

CREATE UNIQUE INDEX "fiscal_tax_rules_tenant_id_id_key" ON "fiscal_tax_rules"("tenant_id", "id");
CREATE INDEX "fiscal_tax_rules_tenant_scope_status_effective_idx" ON "fiscal_tax_rules"("tenant_id", "scope_type", "status", "effective_from");
CREATE INDEX "fiscal_tax_rules_tenant_yard_tax_effective_idx" ON "fiscal_tax_rules"("tenant_id", "yard_id", "tax_code", "effective_from");
CREATE INDEX "fiscal_tax_rules_tenant_group_tax_effective_idx" ON "fiscal_tax_rules"("tenant_id", "economic_group_id", "tax_code", "effective_from");

ALTER TABLE "fiscal_tax_rules" ADD CONSTRAINT "fiscal_tax_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_tax_rules" ADD CONSTRAINT "fiscal_tax_rules_group_id_fkey" FOREIGN KEY ("economic_group_id") REFERENCES "economic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_tax_rules" ADD CONSTRAINT "fiscal_tax_rules_tenant_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_tax_rules" ADD CONSTRAINT "fiscal_tax_rules_tenant_supersedes_fkey" FOREIGN KEY ("tenant_id", "supersedes_rule_id") REFERENCES "fiscal_tax_rules"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "tenant_fiscal_settings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "economic_group_id" UUID,
  "supersedes_setting_id" UUID,
  "scope_type" TEXT NOT NULL,
  "issuer_document" TEXT NOT NULL,
  "issuer_municipality_code" TEXT NOT NULL,
  "credential_secret_ref" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "effective_from" DATE,
  "effective_to" DATE,
  "approved_by" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "tenant_fiscal_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tenant_fiscal_settings_scope_chk" CHECK (("scope_type" = 'GROUP' AND "economic_group_id" IS NOT NULL) OR ("scope_type" = 'TENANT' AND "economic_group_id" IS NULL)),
  CONSTRAINT "tenant_fiscal_settings_document_chk" CHECK ("issuer_document" ~ '^[0-9]{14}$'),
  CONSTRAINT "tenant_fiscal_settings_municipality_chk" CHECK ("issuer_municipality_code" ~ '^[0-9]{7}$'),
  CONSTRAINT "tenant_fiscal_settings_status_chk" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'RETIRED')),
  CONSTRAINT "tenant_fiscal_settings_dates_chk" CHECK ("effective_to" IS NULL OR "effective_from" IS NULL OR "effective_to" > "effective_from"),
  CONSTRAINT "tenant_fiscal_settings_approval_chk" CHECK (("status" = 'DRAFT' AND "approved_by" IS NULL AND "approved_at" IS NULL) OR ("status" <> 'DRAFT' AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL))
);

CREATE UNIQUE INDEX "tenant_fiscal_settings_tenant_id_id_key" ON "tenant_fiscal_settings"("tenant_id", "id");
CREATE INDEX "tenant_fiscal_settings_tenant_scope_status_effective_idx" ON "tenant_fiscal_settings"("tenant_id", "scope_type", "status", "effective_from");
CREATE INDEX "tenant_fiscal_settings_tenant_group_effective_idx" ON "tenant_fiscal_settings"("tenant_id", "economic_group_id", "effective_from");

ALTER TABLE "tenant_fiscal_settings" ADD CONSTRAINT "tenant_fiscal_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tenant_fiscal_settings" ADD CONSTRAINT "tenant_fiscal_settings_group_id_fkey" FOREIGN KEY ("economic_group_id") REFERENCES "economic_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tenant_fiscal_settings" ADD CONSTRAINT "tenant_fiscal_settings_tenant_supersedes_fkey" FOREIGN KEY ("tenant_id", "supersedes_setting_id") REFERENCES "tenant_fiscal_settings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fiscal_service_classifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_service_classifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_service_classifications_tenant_isolation" ON "fiscal_service_classifications" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "fiscal_tax_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_tax_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_tax_rules_tenant_isolation" ON "fiscal_tax_rules" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "tenant_fiscal_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_fiscal_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_fiscal_settings_tenant_isolation" ON "tenant_fiscal_settings" USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

INSERT INTO permissions (key, description) VALUES
  ('fiscal_documents:read', 'Consultar documentos e configuração fiscal da própria organização.'),
  ('fiscal_config:manage', 'Cadastrar versões de serviços, impostos e identidade fiscal.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE
  (p.key = 'fiscal_documents:read' AND r.key IN ('tenant_admin', 'manager', 'finance', 'auditor')) OR
  (p.key = 'fiscal_config:manage' AND r.key IN ('tenant_admin', 'manager'))
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
