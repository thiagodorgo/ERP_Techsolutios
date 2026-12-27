BEGIN;

ALTER TABLE "tenant_fiscal_settings"
  ADD COLUMN "dps_series" TEXT;

CREATE TABLE "fiscal_dps_sequences" (
  "tenant_id" UUID NOT NULL,
  "issuer_document" TEXT NOT NULL,
  "issuer_municipality_code" TEXT NOT NULL,
  "series" TEXT NOT NULL,
  "last_number" BIGINT NOT NULL,
  CONSTRAINT "fiscal_dps_sequences_pkey" PRIMARY KEY ("tenant_id", "issuer_document", "issuer_municipality_code", "series"),
  CONSTRAINT "fiscal_dps_sequences_number_chk" CHECK ("last_number" > 0),
  CONSTRAINT "fiscal_dps_sequences_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id")
    ON UPDATE CASCADE ON DELETE RESTRICT
);

ALTER TABLE "fiscal_dps_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_dps_sequences" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_dps_sequences_tenant_isolation" ON "fiscal_dps_sequences"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "fiscal_documents"
  ADD COLUMN "provider_code" TEXT,
  ADD COLUMN "provider_contract_version" TEXT,
  ADD COLUMN "dps_id" TEXT,
  ADD COLUMN "dps_series" TEXT,
  ADD COLUMN "dps_number" BIGINT,
  ADD COLUMN "provider_xml" BYTEA,
  ADD COLUMN "provider_xml_sha256" TEXT;

CREATE UNIQUE INDEX "fiscal_documents_tenant_dps_key"
  ON "fiscal_documents" ("tenant_id", "dps_id");

COMMIT;
