-- B-LEG-M08-10 — consulta externa paga de proprietário; somente estruturas aditivas.
BEGIN;

CREATE TABLE "external_lookup_limits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "daily_limit" INTEGER NOT NULL,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "external_lookup_limits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_lookup_limits_daily_limit_chk" CHECK ("daily_limit" BETWEEN 1 AND 10000)
);

CREATE TABLE "external_lookup_daily_usages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "usage_date" DATE NOT NULL,
  "used_count" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "external_lookup_daily_usages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_lookup_daily_usages_count_chk" CHECK ("used_count" >= 0)
);

CREATE TABLE "external_lookup_calls" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "party_id" UUID,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "unit_cost" DECIMAL(20,6) NOT NULL,
  "currency" TEXT NOT NULL,
  "result_opaque" JSONB,
  "failure_reason" TEXT,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "external_lookup_calls_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_lookup_calls_status_chk" CHECK ("status" IN ('FOUND','NOT_FOUND','FAILED')),
  CONSTRAINT "external_lookup_calls_source_chk" CHECK (length(btrim("source")) > 0),
  CONSTRAINT "external_lookup_calls_cost_chk" CHECK ("unit_cost" >= 0),
  CONSTRAINT "external_lookup_calls_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "external_lookup_calls_result_chk" CHECK ("result_opaque" IS NULL OR jsonb_typeof("result_opaque") = 'object'),
  CONSTRAINT "external_lookup_calls_failure_chk" CHECK (("status" = 'FAILED') = ("failure_reason" IS NOT NULL))
);

CREATE UNIQUE INDEX "external_lookup_limits_tenant_id_id_key" ON "external_lookup_limits"("tenant_id", "id");
CREATE UNIQUE INDEX "external_lookup_limits_tenant_id_user_id_key" ON "external_lookup_limits"("tenant_id", "user_id");
CREATE INDEX "external_lookup_limits_tenant_id_updated_at_idx" ON "external_lookup_limits"("tenant_id", "updated_at");
CREATE UNIQUE INDEX "external_lookup_daily_usages_tenant_id_id_key" ON "external_lookup_daily_usages"("tenant_id", "id");
CREATE UNIQUE INDEX "external_lookup_daily_usages_tenant_id_user_id_usage_date_key" ON "external_lookup_daily_usages"("tenant_id", "user_id", "usage_date");
CREATE INDEX "external_lookup_daily_usages_tenant_id_usage_date_idx" ON "external_lookup_daily_usages"("tenant_id", "usage_date");
CREATE UNIQUE INDEX "external_lookup_calls_tenant_id_id_key" ON "external_lookup_calls"("tenant_id", "id");
CREATE INDEX "external_lookup_calls_tenant_id_user_id_occurred_at_idx" ON "external_lookup_calls"("tenant_id", "user_id", "occurred_at");
CREATE INDEX "external_lookup_calls_tenant_id_process_id_occurred_at_idx" ON "external_lookup_calls"("tenant_id", "process_id", "occurred_at");

ALTER TABLE "external_lookup_limits" ADD CONSTRAINT "external_lookup_limits_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_limits" ADD CONSTRAINT "external_lookup_limits_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_daily_usages" ADD CONSTRAINT "external_lookup_daily_usages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_daily_usages" ADD CONSTRAINT "external_lookup_daily_usages_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_calls" ADD CONSTRAINT "external_lookup_calls_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_calls" ADD CONSTRAINT "external_lookup_calls_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_calls" ADD CONSTRAINT "external_lookup_calls_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_calls" ADD CONSTRAINT "external_lookup_calls_tenant_id_party_id_fkey" FOREIGN KEY ("tenant_id", "party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION external_lookup_calls_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation';
END;
$$;
CREATE TRIGGER "external_lookup_calls_block_mutation" BEFORE UPDATE OR DELETE ON "external_lookup_calls" FOR EACH ROW EXECUTE FUNCTION external_lookup_calls_block_mutation();

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['external_lookup_limits','external_lookup_daily_usages','external_lookup_calls'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  END LOOP;
END $rls$;

INSERT INTO permissions (key, description) VALUES
  ('parties:external_lookup', 'Consultar proprietário em base externa paga')
ON CONFLICT (key) DO NOTHING;

WITH grants(role_key, permission_key) AS (
  VALUES
    ('super_admin','parties:external_lookup'),
    ('platform_admin','parties:external_lookup'),
    ('tenant_admin','parties:external_lookup'),
    ('operator','parties:external_lookup'),
    ('legacy_yard_operator','parties:external_lookup'),
    ('legacy_yard_supervisor','parties:external_lookup')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM grants g JOIN roles r ON r.key=g.role_key AND r.tenant_id IS NULL JOIN permissions p ON p.key=g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
