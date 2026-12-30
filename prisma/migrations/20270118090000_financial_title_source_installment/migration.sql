-- B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — parcela do seguro da frota.
-- ALTER ADITIVO sobre financial_titles + ALTERAÇÃO DE ÍNDICE NOMEADA (plano-B-FROTA-INTERLIGADA §4.3:
-- "F4, seguro: uma conta por parcela. O índice único por origem passa a incluir a parcela."):
--
--   SAI:  financial_titles_source_direction_active_key (migration 20260822000000) — no MÁXIMO 1 título
--         ATIVO por (tenant, source_type, source_id, direction).
--   ENTRA: financial_titles_source_single_active_key — MESMA chave e MESMO predicado, restrito às linhas
--         SEM parcela (source_installment IS NULL): comportamento atual de fuel_log/maintenance_order/fine
--         e de títulos únicos legados de insurance_policy fica INTACTO.
--   ENTRA: financial_titles_source_installment_active_key — no MÁXIMO 1 título ATIVO por (tenant,
--         source_type, source_id, direction, source_installment): é a identidade de "UMA conta a pagar por
--         parcela, UMA VEZ SÓ" mesmo com dois pedidos simultâneos (o segundo colide P2002 → 409
--         source_already_launched). A mistura título-único + agenda segue barrada no aplicativo
--         (pré-checa de zero títulos ativos na transação do lançamento).
--
-- source_installment: número da parcela (1..99 — teto do produto MAX_INSTALLMENTS) na agenda da ORIGEM.
-- NULL = título sem parcela. SEM backfill: todas as linhas existentes permanecem NULL e caem no índice
-- single. O CHECK exige source_id quando há parcela. As colunas herdam a RLS da tabela (ENABLE/FORCE +
-- financial_titles_tenant_isolation desde 20260810000000) — nenhuma policy nova.
-- launch_id/installment_number/installment_total NÃO são tocados: financial_titles_installment_chk segue
-- exigindo os três juntos (lançamento B-LEG-M04-02b); a parcela POR ORIGEM usa source_installment.
--
-- Rollback (ordem reversa; up-only por política — DROP só em rollback manual):
--   DROP INDEX IF EXISTS "financial_titles_source_installment_active_key";
--   DROP INDEX IF EXISTS "financial_titles_source_single_active_key";
--   CREATE UNIQUE INDEX "financial_titles_source_direction_active_key" ON "financial_titles" ("tenant_id", "source_type", "source_id", "direction") WHERE "deleted_at" IS NULL AND "source_id" IS NOT NULL;
--   ALTER TABLE "financial_titles" DROP CONSTRAINT IF EXISTS "financial_titles_source_installment_chk";
--   ALTER TABLE "financial_titles" DROP COLUMN IF EXISTS "source_installment";

BEGIN;

ALTER TABLE "financial_titles" ADD COLUMN "source_installment" INTEGER;

ALTER TABLE "financial_titles" ADD CONSTRAINT "financial_titles_source_installment_chk" CHECK (
  "source_installment" IS NULL
  OR ("source_id" IS NOT NULL AND "source_installment" >= 1 AND "source_installment" <= 99)
);

DROP INDEX IF EXISTS "financial_titles_source_direction_active_key";

CREATE UNIQUE INDEX "financial_titles_source_single_active_key"
  ON "financial_titles" ("tenant_id", "source_type", "source_id", "direction")
  WHERE "deleted_at" IS NULL AND "source_id" IS NOT NULL AND "source_installment" IS NULL;

CREATE UNIQUE INDEX "financial_titles_source_installment_active_key"
  ON "financial_titles" ("tenant_id", "source_type", "source_id", "direction", "source_installment")
  WHERE "deleted_at" IS NULL AND "source_id" IS NOT NULL AND "source_installment" IS NOT NULL;

COMMIT;
