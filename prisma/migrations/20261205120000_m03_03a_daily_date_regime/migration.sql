-- B-LEG-M03-03a (R-6) — DIÁRIA POR DATA (`DATE_BASED`): as duas regras de data no perfil normativo e os
-- termos da diária (franquia F e teto C do item, DECIMAL(20,6) do serviço-catálogo apontado pelo perfil)
-- congelados no retrato do processo na abertura. Migração ADITIVA: nenhuma coluna removida/renomeada,
-- nenhum dado existente atualizado. Processo aberto ANTES desta migração fica com as regras em `false` e
-- os termos em NULL, e conta exatamente como hoje (nada retroage).
-- Sem CHECK de exclusão entre as duas regras: a combinação não foi medida no legado (§11 do plano); a
-- recusa mora no validador do perfil (422 `daily_date_rules_combination_not_supported`, R-6).
-- As funções do retrato são recriadas (CREATE OR REPLACE) com o corpo de hoje + as colunas novas; os
-- gatilhos `impound_processes_regime_stamp`/`impound_processes_regime_immutable` (20260901100000) não mudam.
BEGIN;

ALTER TABLE public."jurisdiction_profiles" ADD COLUMN "daily_date_midnight_rule" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "daily_date_overnight_rule" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public."impound_processes" ADD COLUMN "regime_daily_date_midnight_rule" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "regime_daily_date_overnight_rule" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "regime_daily_free_allowance" DECIMAL(20,6), ADD COLUMN "regime_daily_quantity_cap" DECIMAL(20,6);

ALTER TABLE public."impound_processes" ADD CONSTRAINT "impound_processes_regime_daily_free_allowance_nonnegative" CHECK ("regime_daily_free_allowance" IS NULL OR "regime_daily_free_allowance" >= 0), ADD CONSTRAINT "impound_processes_regime_daily_quantity_cap_nonnegative" CHECK ("regime_daily_quantity_cap" IS NULL OR "regime_daily_quantity_cap" >= 0);

CREATE OR REPLACE FUNCTION public."impound_process_regime_stamp"() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $m0303astamp$
DECLARE p RECORD; s RECORD;
BEGIN
  SELECT "scope", "owner_notif_days", "notice_edict_day", "auction_eligible_day", "auction_edict_business_days", "daily_model", "daily_cap", "release_requirements", "daily_service_catalog_id", "daily_date_midnight_rule", "daily_date_overnight_rule"
    INTO p FROM public."jurisdiction_profiles" WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."profile_id";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'impound_processes: perfil normativo inexistente nesta organizacao' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'impound_processes_tenant_id_profile_id_fkey';
  END IF;
  NEW."regime_scope" := p."scope";
  NEW."regime_owner_notif_days" := p."owner_notif_days";
  NEW."regime_notice_edict_day" := p."notice_edict_day";
  NEW."regime_auction_eligible_day" := p."auction_eligible_day";
  NEW."regime_auction_edict_business_days" := p."auction_edict_business_days";
  NEW."regime_daily_model" := p."daily_model";
  NEW."regime_daily_cap" := p."daily_cap";
  NEW."regime_release_requirements" := p."release_requirements";
  NEW."regime_daily_service_catalog_id" := p."daily_service_catalog_id";
  NEW."regime_daily_date_midnight_rule" := p."daily_date_midnight_rule";
  NEW."regime_daily_date_overnight_rule" := p."daily_date_overnight_rule";
  -- Termos da diária (R-6): franquia e teto do ITEM congelados a partir do serviço de diária do perfil
  -- (mesma organização — a FK composta já garante). Perfil sem serviço de diária ⇒ os dois termos ficam NULL.
  IF p."daily_service_catalog_id" IS NOT NULL THEN
    SELECT "free_allowance", "quantity_cap"
      INTO s FROM public."service_catalog" WHERE "tenant_id" = NEW."tenant_id" AND "id" = p."daily_service_catalog_id";
    IF FOUND THEN
      NEW."regime_daily_free_allowance" := s."free_allowance";
      NEW."regime_daily_quantity_cap" := s."quantity_cap";
    END IF;
  END IF;
  RETURN NEW;
END;
$m0303astamp$;

CREATE OR REPLACE FUNCTION public."impound_process_regime_immutable"() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $m0303aimmut$
BEGIN
  IF NEW."profile_id" IS DISTINCT FROM OLD."profile_id" OR NEW."regime_scope" IS DISTINCT FROM OLD."regime_scope" OR NEW."regime_owner_notif_days" IS DISTINCT FROM OLD."regime_owner_notif_days" OR NEW."regime_notice_edict_day" IS DISTINCT FROM OLD."regime_notice_edict_day" OR NEW."regime_auction_eligible_day" IS DISTINCT FROM OLD."regime_auction_eligible_day" OR NEW."regime_auction_edict_business_days" IS DISTINCT FROM OLD."regime_auction_edict_business_days" OR NEW."regime_daily_model" IS DISTINCT FROM OLD."regime_daily_model" OR NEW."regime_daily_cap" IS DISTINCT FROM OLD."regime_daily_cap" OR NEW."regime_release_requirements" IS DISTINCT FROM OLD."regime_release_requirements" OR NEW."regime_daily_service_catalog_id" IS DISTINCT FROM OLD."regime_daily_service_catalog_id" OR NEW."regime_daily_date_midnight_rule" IS DISTINCT FROM OLD."regime_daily_date_midnight_rule" OR NEW."regime_daily_date_overnight_rule" IS DISTINCT FROM OLD."regime_daily_date_overnight_rule" OR NEW."regime_daily_free_allowance" IS DISTINCT FROM OLD."regime_daily_free_allowance" OR NEW."regime_daily_quantity_cap" IS DISTINCT FROM OLD."regime_daily_quantity_cap" THEN
    RAISE EXCEPTION 'impound_processes: regime normativo do processo e imutavel' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$m0303aimmut$;

COMMIT;

-- ROLLBACK (desligar a diária por data sem perder o retrato). Executar numa transação com ON_ERROR_STOP.
-- Primeiro restaurar os dois corpos de função VERBATIM da migração
-- 20260901100000_impound_process_regime_snapshot (os CREATE FUNCTION $b12stamp$/$b12immut$ de lá, como
-- CREATE OR REPLACE), e depois executar as sentenças abaixo:
--   ALTER TABLE "impound_processes" DROP CONSTRAINT IF EXISTS "impound_processes_regime_daily_free_allowance_nonnegative";
--   ALTER TABLE "impound_processes" DROP CONSTRAINT IF EXISTS "impound_processes_regime_daily_quantity_cap_nonnegative";
--   ALTER TABLE "impound_processes" DROP COLUMN IF EXISTS "regime_daily_quantity_cap";
--   ALTER TABLE "impound_processes" DROP COLUMN IF EXISTS "regime_daily_free_allowance";
--   ALTER TABLE "impound_processes" DROP COLUMN IF EXISTS "regime_daily_date_overnight_rule";
--   ALTER TABLE "impound_processes" DROP COLUMN IF EXISTS "regime_daily_date_midnight_rule";
--   ALTER TABLE "jurisdiction_profiles" DROP COLUMN IF EXISTS "daily_date_overnight_rule";
--   ALTER TABLE "jurisdiction_profiles" DROP COLUMN IF EXISTS "daily_date_midnight_rule";
