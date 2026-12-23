BEGIN;

CREATE TABLE "process_operational_profiles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "removal_km" NUMERIC(12, 3),
  "removal_platform_type" TEXT,
  "declared_vehicle_value" NUMERIC(18, 2),
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "process_operational_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "process_operational_profiles_removal_km_nonnegative_ck" CHECK ("removal_km" IS NULL OR "removal_km" >= 0),
  CONSTRAINT "process_operational_profiles_value_nonnegative_ck" CHECK ("declared_vehicle_value" IS NULL OR "declared_vehicle_value" >= 0),
  CONSTRAINT "process_operational_profiles_platform_length_ck" CHECK ("removal_platform_type" IS NULL OR char_length("removal_platform_type") BETWEEN 1 AND 120),
  CONSTRAINT "process_operational_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "process_operational_profiles_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "process_operational_profiles_tenant_process_uq" ON "process_operational_profiles"("tenant_id", "process_id");
CREATE INDEX "process_operational_profiles_tenant_created_idx" ON "process_operational_profiles"("tenant_id", "created_at");

ALTER TABLE "process_operational_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "process_operational_profiles" FORCE ROW LEVEL SECURITY;
CREATE POLICY "process_operational_profiles_tenant_isolation" ON "process_operational_profiles"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE TABLE "process_legal_restrictions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "valid_from" TIMESTAMPTZ(6) NOT NULL,
  "valid_to" TIMESTAMPTZ(6),
  "case_number" TEXT,
  "legacy_block_code" TEXT,
  "closure_reason" TEXT,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "process_legal_restrictions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "process_legal_restrictions_type_ck" CHECK ("type" IN ('RENAJUD', 'FINANCING', 'THEFT', 'BLOCK', 'JUDICIAL_CASE')),
  CONSTRAINT "process_legal_restrictions_origin_ck" CHECK ("origin" IN ('MANUAL', 'OFFICIAL_DOCUMENT', 'EXTERNAL_LOOKUP')),
  CONSTRAINT "process_legal_restrictions_reason_ck" CHECK (char_length("reason") BETWEEN 1 AND 1000),
  CONSTRAINT "process_legal_restrictions_validity_ck" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from"),
  CONSTRAINT "process_legal_restrictions_closure_reason_ck" CHECK (("valid_to" IS NULL AND "closure_reason" IS NULL) OR ("valid_to" IS NOT NULL AND "closure_reason" IS NOT NULL AND char_length("closure_reason") BETWEEN 1 AND 500)),
  CONSTRAINT "process_legal_restrictions_case_number_ck" CHECK ("case_number" IS NULL OR char_length("case_number") BETWEEN 1 AND 120),
  CONSTRAINT "process_legal_restrictions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "process_legal_restrictions_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "process_legal_restrictions_tenant_process_valid_to_idx" ON "process_legal_restrictions"("tenant_id", "process_id", "valid_to");
CREATE INDEX "process_legal_restrictions_tenant_type_valid_to_idx" ON "process_legal_restrictions"("tenant_id", "type", "valid_to");

ALTER TABLE "process_legal_restrictions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "process_legal_restrictions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "process_legal_restrictions_tenant_isolation" ON "process_legal_restrictions"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
