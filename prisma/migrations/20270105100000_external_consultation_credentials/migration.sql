BEGIN;
CREATE TABLE "external_consultation_credentials" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "partner_name" TEXT NOT NULL,
  "partner_cnpj" TEXT NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "revoked_by" UUID,
  "revoked_at" TIMESTAMPTZ(6),
  "revoke_reason" TEXT,
  CONSTRAINT "external_consultation_credentials_pkey" PRIMARY KEY ("tenant_id", "id"),
  CONSTRAINT "external_consultation_credentials_tenant_id_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "external_consultation_credentials_partner_name_chk" CHECK ("partner_name" ~ '[^[:space:]]'),
  CONSTRAINT "external_consultation_credentials_partner_cnpj_chk" CHECK ("partner_cnpj" ~ '^[0-9]{14}$'),
  CONSTRAINT "external_consultation_credentials_revocation_chk" CHECK (
    ("revoked_by" IS NULL AND "revoked_at" IS NULL AND "revoke_reason" IS NULL)
    OR ("revoked_by" IS NOT NULL AND "revoked_at" IS NOT NULL AND "revoke_reason" IS NOT NULL
        AND "revoke_reason" ~ '[^[:space:]]')
  )
);
CREATE UNIQUE INDEX "external_consultation_credentials_active_partner_key"
  ON "external_consultation_credentials" ("tenant_id", "partner_cnpj") WHERE "revoked_at" IS NULL;
ALTER TABLE "external_consultation_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_consultation_credentials" FORCE ROW LEVEL SECURITY;
CREATE POLICY "external_consultation_credentials_tenant_isolation" ON "external_consultation_credentials"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;

-- Rollback manual, somente com backup e sem credenciais a preservar:
-- BEGIN;
-- DROP TABLE "external_consultation_credentials";
-- COMMIT;
