-- B-LEG-M03-03c — composição de entrada, recibo imutável e snapshot da trava de custódia.
BEGIN;

ALTER TABLE public."jurisdiction_profiles"
  ADD COLUMN "entry_composition_required" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public."impound_processes"
  ADD COLUMN "regime_entry_composition_required" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE public."charge_entry_receipts" (
  "tenant_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "process_id" UUID NOT NULL,
  "request_hash" CHAR(64) NOT NULL,
  "exempt" BOOLEAN NOT NULL DEFAULT false,
  "exemption_reason" TEXT,
  "result_charge_ids" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "charge_entry_receipts_pkey" PRIMARY KEY (tenant_id, actor_user_id, client_action_id),
  CONSTRAINT "charge_entry_receipts_tenant_process_key" UNIQUE (tenant_id, process_id),
  CONSTRAINT "charge_entry_receipts_exemption_check" CHECK (("exempt" AND char_length("exemption_reason") BETWEEN 5 AND 500) OR (NOT "exempt" AND "exemption_reason" IS NULL)),
  CONSTRAINT "charge_entry_receipts_result_ids_check" CHECK (jsonb_typeof("result_charge_ids") = 'array'),
  CONSTRAINT "charge_entry_receipts_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES public."tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "charge_entry_receipts_actor_fkey" FOREIGN KEY ("tenant_id", "actor_user_id") REFERENCES public."users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "charge_entry_receipts_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES public."impound_processes"("tenant_id", "id") ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION public."charge_entry_receipts_immutable"() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $m0303cimmutable$
BEGIN
  RAISE EXCEPTION 'charge_entry_receipts is append-only' USING ERRCODE = 'restrict_violation';
END;
$m0303cimmutable$;

CREATE TRIGGER "charge_entry_receipts_immutable"
  BEFORE UPDATE OR DELETE ON public."charge_entry_receipts"
  FOR EACH ROW EXECUTE FUNCTION public."charge_entry_receipts_immutable"();

CREATE OR REPLACE FUNCTION public.app_current_tenant_id() RETURNS UUID
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp
RETURN NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;

ALTER TABLE charge_entry_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE charge_entry_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY "charge_entry_receipts_tenant_isolation" ON public."charge_entry_receipts"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

CREATE OR REPLACE FUNCTION public."impound_process_regime_stamp"() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $m0303cstamp$
DECLARE p RECORD; s RECORD;
BEGIN
  SELECT "scope", "owner_notif_days", "notice_edict_day", "auction_eligible_day", "auction_edict_business_days", "daily_model", "daily_cap", "release_requirements", "daily_service_catalog_id", "daily_date_midnight_rule", "daily_date_overnight_rule", "entry_composition_required"
    INTO p FROM public."jurisdiction_profiles" WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."profile_id";
  IF NOT FOUND THEN RAISE EXCEPTION 'impound_processes: perfil normativo inexistente nesta organizacao' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'impound_processes_tenant_id_profile_id_fkey'; END IF;
  NEW."regime_scope" := p."scope"; NEW."regime_owner_notif_days" := p."owner_notif_days"; NEW."regime_notice_edict_day" := p."notice_edict_day"; NEW."regime_auction_eligible_day" := p."auction_eligible_day"; NEW."regime_auction_edict_business_days" := p."auction_edict_business_days"; NEW."regime_daily_model" := p."daily_model"; NEW."regime_daily_cap" := p."daily_cap"; NEW."regime_release_requirements" := p."release_requirements"; NEW."regime_daily_service_catalog_id" := p."daily_service_catalog_id"; NEW."regime_daily_date_midnight_rule" := p."daily_date_midnight_rule"; NEW."regime_daily_date_overnight_rule" := p."daily_date_overnight_rule"; NEW."regime_entry_composition_required" := p."entry_composition_required";
  IF p."daily_service_catalog_id" IS NOT NULL THEN SELECT "free_allowance", "quantity_cap" INTO s FROM public."service_catalog" WHERE "tenant_id" = NEW."tenant_id" AND "id" = p."daily_service_catalog_id"; IF FOUND THEN NEW."regime_daily_free_allowance" := s."free_allowance"; NEW."regime_daily_quantity_cap" := s."quantity_cap"; END IF; END IF;
  RETURN NEW;
END;
$m0303cstamp$;

CREATE OR REPLACE FUNCTION public."impound_process_regime_immutable"() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $m0303cimmut$
BEGIN
  IF NEW."profile_id" IS DISTINCT FROM OLD."profile_id" OR NEW."regime_scope" IS DISTINCT FROM OLD."regime_scope" OR NEW."regime_owner_notif_days" IS DISTINCT FROM OLD."regime_owner_notif_days" OR NEW."regime_notice_edict_day" IS DISTINCT FROM OLD."regime_notice_edict_day" OR NEW."regime_auction_eligible_day" IS DISTINCT FROM OLD."regime_auction_eligible_day" OR NEW."regime_auction_edict_business_days" IS DISTINCT FROM OLD."regime_auction_edict_business_days" OR NEW."regime_daily_model" IS DISTINCT FROM OLD."regime_daily_model" OR NEW."regime_daily_cap" IS DISTINCT FROM OLD."regime_daily_cap" OR NEW."regime_release_requirements" IS DISTINCT FROM OLD."regime_release_requirements" OR NEW."regime_daily_service_catalog_id" IS DISTINCT FROM OLD."regime_daily_service_catalog_id" OR NEW."regime_daily_date_midnight_rule" IS DISTINCT FROM OLD."regime_daily_date_midnight_rule" OR NEW."regime_daily_date_overnight_rule" IS DISTINCT FROM OLD."regime_daily_date_overnight_rule" OR NEW."regime_daily_free_allowance" IS DISTINCT FROM OLD."regime_daily_free_allowance" OR NEW."regime_daily_quantity_cap" IS DISTINCT FROM OLD."regime_daily_quantity_cap" OR NEW."regime_entry_composition_required" IS DISTINCT FROM OLD."regime_entry_composition_required" THEN RAISE EXCEPTION 'impound_processes: regime normativo do processo e imutavel' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END;
$m0303cimmut$;

COMMIT;

-- ROLLBACK: restaurar primeiro, verbatim, os corpos $m0303astamp$ e $m0303aimmut$ da migração
-- 20261205120000_m03_03a_daily_date_regime; então remover policy, tabela e as duas colunas desta migração.
