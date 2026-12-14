-- B-LEG-M02-13a — Ficha de Avaliação: 6 campos opcionais no laudo de vistoria de recepção.
-- Aditiva, NULA por padrão, sem backfill e sem CHECK que force default. fuel_quantity é Decimal(10,1) servido
-- como STRING (mesmo invariante do odometer_km). plate_condition/fuel_type são texto livre, validados na APP.
-- Idempotente (ADD COLUMN IF NOT EXISTS) e transacional (D-MIGRACAO-COM-TRANSACAO-EXPLICITA): mais de uma
-- sentença ⇒ BEGIN;/COMMIT; no próprio arquivo. Nenhuma tabela além de impound_intake_inspections é tocada.
BEGIN;

ALTER TABLE "impound_intake_inspections" ADD COLUMN IF NOT EXISTS "door_count" INTEGER;
ALTER TABLE "impound_intake_inspections" ADD COLUMN IF NOT EXISTS "manufacture_year" INTEGER;
ALTER TABLE "impound_intake_inspections" ADD COLUMN IF NOT EXISTS "plate_condition" TEXT;
ALTER TABLE "impound_intake_inspections" ADD COLUMN IF NOT EXISTS "fuel_type" TEXT;
ALTER TABLE "impound_intake_inspections" ADD COLUMN IF NOT EXISTS "fuel_quantity" DECIMAL(10,1);
ALTER TABLE "impound_intake_inspections" ADD COLUMN IF NOT EXISTS "has_key" BOOLEAN;

COMMIT;

-- ROLLBACK (runbook de descida; uma sentença por linha comentada):
-- ALTER TABLE "impound_intake_inspections" DROP COLUMN IF EXISTS "door_count";
-- ALTER TABLE "impound_intake_inspections" DROP COLUMN IF EXISTS "manufacture_year";
-- ALTER TABLE "impound_intake_inspections" DROP COLUMN IF EXISTS "plate_condition";
-- ALTER TABLE "impound_intake_inspections" DROP COLUMN IF EXISTS "fuel_type";
-- ALTER TABLE "impound_intake_inspections" DROP COLUMN IF EXISTS "fuel_quantity";
-- ALTER TABLE "impound_intake_inspections" DROP COLUMN IF EXISTS "has_key";
