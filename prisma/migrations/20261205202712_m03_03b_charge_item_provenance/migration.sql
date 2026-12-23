-- B-LEG-M03-03b (R-1, R-2, R-3) — PROVENIÊNCIA DO ENCARGO: colunas de rastreabilidade que ligam cada
-- linha do ledger ao item do catálogo de serviço e armazenam a quantidade informada pelo operador e os
-- descontos de franquia e teto aplicados pelo motor (charge.item-terms.ts). Migração ADITIVA: nenhuma
-- coluna removida/renomeada, nenhum dado existente atualizado. Linha antiga (manual sem item) fica com
-- as colunas novas em NULL.
BEGIN;

ALTER TABLE public."process_charges"
  ADD COLUMN "service_catalog_id" UUID,
  ADD COLUMN "billing_mode" TEXT,
  ADD COLUMN "informed_quantity" DECIMAL(12,2),
  ADD COLUMN "franchise_applied" DECIMAL(20,6),
  ADD COLUMN "cap_applied" DECIMAL(20,6);

ALTER TABLE public."process_charges"
  ADD CONSTRAINT "process_charges_informed_quantity_nonnegative"
    CHECK ("informed_quantity" IS NULL OR "informed_quantity" >= 0),
  ADD CONSTRAINT "process_charges_franchise_applied_nonnegative"
    CHECK ("franchise_applied" IS NULL OR "franchise_applied" >= 0),
  ADD CONSTRAINT "process_charges_cap_applied_nonnegative"
    CHECK ("cap_applied" IS NULL OR "cap_applied" >= 0),
  ADD CONSTRAINT "process_charges_charged_not_above_informed"
    CHECK ("informed_quantity" IS NULL OR "quantity" <= "informed_quantity");

CREATE INDEX "process_charges_tenant_id_process_id_service_catalog_id_idx"
  ON public."process_charges" ("tenant_id", "process_id", "service_catalog_id");

COMMIT;

-- ROLLBACK: remover índice, CHECKs e colunas.
--   DROP INDEX IF EXISTS "process_charges_tenant_id_process_id_service_catalog_id_idx";
--   ALTER TABLE "process_charges" DROP CONSTRAINT IF EXISTS "process_charges_charged_not_above_informed";
--   ALTER TABLE "process_charges" DROP CONSTRAINT IF EXISTS "process_charges_cap_applied_nonnegative";
--   ALTER TABLE "process_charges" DROP CONSTRAINT IF EXISTS "process_charges_franchise_applied_nonnegative";
--   ALTER TABLE "process_charges" DROP CONSTRAINT IF EXISTS "process_charges_informed_quantity_nonnegative";
--   ALTER TABLE "process_charges" DROP COLUMN IF EXISTS "cap_applied";
--   ALTER TABLE "process_charges" DROP COLUMN IF EXISTS "franchise_applied";
--   ALTER TABLE "process_charges" DROP COLUMN IF EXISTS "informed_quantity";
--   ALTER TABLE "process_charges" DROP COLUMN IF EXISTS "billing_mode";
--   ALTER TABLE "process_charges" DROP COLUMN IF EXISTS "service_catalog_id";