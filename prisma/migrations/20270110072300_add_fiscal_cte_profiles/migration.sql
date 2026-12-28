BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "fiscal_cte_profiles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "issuer_setting_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "model" INTEGER NOT NULL,
  "uf" TEXT NOT NULL,
  "cfop" TEXT NOT NULL,
  "nature" TEXT NOT NULL,
  "series" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "source_ref" TEXT NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_cte_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_cte_profiles_issuer_fkey"
    FOREIGN KEY ("tenant_id", "issuer_setting_id") REFERENCES "tenant_fiscal_settings" ("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_cte_profiles_version_check" CHECK ("version" > 0),
  CONSTRAINT "fiscal_cte_profiles_status_check" CHECK ("status" = 'DRAFT'),
  CONSTRAINT "fiscal_cte_profiles_model_check" CHECK ("model" = 57),
  CONSTRAINT "fiscal_cte_profiles_uf_check" CHECK ("uf" ~ '^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$'),
  CONSTRAINT "fiscal_cte_profiles_cfop_check" CHECK ("cfop" ~ '^[0-9]{4}$'),
  CONSTRAINT "fiscal_cte_profiles_nature_check" CHECK (btrim("nature") <> ''),
  CONSTRAINT "fiscal_cte_profiles_series_check" CHECK ("series" ~ '^[0-9]{1,3}$'),
  CONSTRAINT "fiscal_cte_profiles_environment_check" CHECK ("environment" IN ('HOMOLOGATION', 'PRODUCTION')),
  CONSTRAINT "fiscal_cte_profiles_source_ref_check"
    CHECK ("source_ref" ~ '^([A-Za-z0-9_.-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*[.][A-Za-z0-9]+:[1-9][0-9]*$'
      AND "source_ref" !~ '(^|/)[.][.]/')
);

CREATE UNIQUE INDEX "fiscal_cte_profiles_tenant_version_key"
  ON "fiscal_cte_profiles" ("tenant_id", "version");

CREATE FUNCTION public."fiscal_cte_profiles_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $guard$
BEGIN
  RAISE EXCEPTION 'fiscal_cte_profiles is append-only' USING ERRCODE = 'restrict_violation';
END;
$guard$;

CREATE TRIGGER "fiscal_cte_profiles_immutable"
  BEFORE UPDATE OR DELETE ON "fiscal_cte_profiles"
  FOR EACH ROW EXECUTE FUNCTION public."fiscal_cte_profiles_immutable"();

ALTER TABLE "fiscal_cte_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_cte_profiles" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_cte_profiles_tenant_isolation" ON "fiscal_cte_profiles"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
