-- B-LEG-M03-CONFERENCIA-PERIODO (F1) — resposta sobre as OUTRAS cobranças do sistema antigo (reboque, taxas), gravada junto
-- da conferência do período já cobrado. ADITIVA: duas colunas e dois CHECK em "legacy_billed_period_checks", que não tem
-- escritor nesta versão. RLS (ENABLE + FORCE) e a política da tabela não mudam. Registro "conferido" sem resposta conta
-- como PENDENTE no código (falha fechada).
--
-- Volta atrás (só depois de reverter o código que lê as colunas; apaga as respostas já gravadas):
--   BEGIN;
--   ALTER TABLE "legacy_billed_period_checks"
--     DROP CONSTRAINT "legacy_billed_period_checks_other_charge_ids_check",
--     DROP CONSTRAINT "legacy_billed_period_checks_other_charges_check",
--     DROP COLUMN "other_charge_ids",
--     DROP COLUMN "other_charges";
--   COMMIT;
BEGIN;

ALTER TABLE "legacy_billed_period_checks"
  ADD COLUMN "other_charges" TEXT,
  ADD COLUMN "other_charge_ids" UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE "legacy_billed_period_checks"
  ADD CONSTRAINT "legacy_billed_period_checks_other_charges_check"
    CHECK ("other_charges" IS NULL OR "other_charges" IN ('none', 'posted')),
  ADD CONSTRAINT "legacy_billed_period_checks_other_charge_ids_check"
    CHECK ("other_charges" IS DISTINCT FROM 'posted' OR cardinality("other_charge_ids") > 0);

COMMIT;
