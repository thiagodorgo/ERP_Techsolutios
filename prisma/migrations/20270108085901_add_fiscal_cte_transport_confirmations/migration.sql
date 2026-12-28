BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "fiscal_cte_transport_confirmations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "confirmed_by_user_id" UUID NOT NULL,
  "confirmed_at" TIMESTAMPTZ(6) NOT NULL,
  "origin_city" TEXT NOT NULL,
  "origin_uf" TEXT NOT NULL,
  "origin_ibge" TEXT NOT NULL,
  "destination_city" TEXT NOT NULL,
  "destination_uf" TEXT NOT NULL,
  "destination_ibge" TEXT NOT NULL,
  CONSTRAINT "fiscal_cte_transport_confirmations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_cte_transport_confirmations_process_fkey"
    FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "fiscal_cte_transport_confirmations_version_check" CHECK ("version" > 0),
  CONSTRAINT "fiscal_cte_transport_confirmations_origin_check"
    CHECK (btrim("origin_city") <> '' AND "origin_uf" ~ '^[A-Z]{2}$' AND "origin_ibge" ~ '^[0-9]{7}$'),
  CONSTRAINT "fiscal_cte_transport_confirmations_destination_check"
    CHECK (btrim("destination_city") <> '' AND "destination_uf" ~ '^[A-Z]{2}$' AND "destination_ibge" ~ '^[0-9]{7}$')
);

CREATE UNIQUE INDEX "fiscal_cte_transport_confirmations_process_version_key"
  ON "fiscal_cte_transport_confirmations" ("tenant_id", "process_id", "version");

CREATE FUNCTION public."fiscal_cte_transport_confirmations_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $guard$
BEGIN
  RAISE EXCEPTION 'fiscal_cte_transport_confirmations is append-only' USING ERRCODE = 'restrict_violation';
END;
$guard$;

CREATE TRIGGER "fiscal_cte_transport_confirmations_immutable"
  BEFORE UPDATE OR DELETE ON "fiscal_cte_transport_confirmations"
  FOR EACH ROW EXECUTE FUNCTION public."fiscal_cte_transport_confirmations_immutable"();

ALTER TABLE "fiscal_cte_transport_confirmations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_cte_transport_confirmations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_cte_transport_confirmations_tenant_isolation" ON "fiscal_cte_transport_confirmations"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
