BEGIN;

ALTER TABLE "tenant_fiscal_settings"
  ADD COLUMN "provider_code" TEXT NOT NULL DEFAULT 'NATIONAL',
  ADD COLUMN "provider_environment" TEXT NOT NULL DEFAULT 'sandbox',
  ADD COLUMN "provider_emitter_id" TEXT,
  ADD COLUMN "provider_contract_version" TEXT NOT NULL DEFAULT '1.02',
  ADD COLUMN "provider_route" TEXT NOT NULL DEFAULT 'national',
  ADD COLUMN "provider_fiscal_profile" JSONB,
  ADD CONSTRAINT "tenant_fiscal_settings_provider_contract_chk" CHECK (
    (provider_code = 'NATIONAL' AND provider_contract_version = '1.02' AND provider_route = 'national') OR
    (provider_code = 'FOCUSNFE' AND provider_contract_version = 'focus-v2') OR
    (provider_code = 'NFEIO' AND provider_contract_version = 'nfeio-v1' AND provider_emitter_id IS NOT NULL) OR
    (provider_code = 'PLUGNOTAS' AND provider_contract_version = '2.4.2')
  ),
  ADD CONSTRAINT "tenant_fiscal_settings_provider_environment_chk" CHECK (provider_environment IN ('sandbox', 'production')),
  ADD CONSTRAINT "tenant_fiscal_settings_provider_route_chk" CHECK (provider_route IN ('municipal', 'national')),
  ADD CONSTRAINT "tenant_fiscal_settings_provider_profile_chk" CHECK (provider_fiscal_profile IS NULL OR jsonb_typeof(provider_fiscal_profile) = 'object'),
  ADD CONSTRAINT "tenant_fiscal_settings_provider_emitter_chk" CHECK (provider_emitter_id IS NULL OR provider_emitter_id ~ '^[a-zA-Z0-9_-]{1,160}$');

CREATE FUNCTION "guard_fiscal_provider_version"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.provider_code, OLD.provider_environment, OLD.provider_emitter_id, OLD.provider_contract_version, OLD.provider_route, OLD.provider_fiscal_profile)
    IS DISTINCT FROM (NEW.provider_code, NEW.provider_environment, NEW.provider_emitter_id, NEW.provider_contract_version, NEW.provider_route, NEW.provider_fiscal_profile) THEN
    RAISE EXCEPTION 'fiscal_provider_version_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "tenant_fiscal_settings_provider_immutable"
  BEFORE UPDATE ON "tenant_fiscal_settings"
  FOR EACH ROW EXECUTE FUNCTION "guard_fiscal_provider_version"();

COMMIT;
