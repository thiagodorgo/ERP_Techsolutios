-- D-DONO-3012-CARGA-QUITADA-A-MENOR-E-DEBITO: origem do abatimento. A conta quitada no sistema antigo por valor menor
-- entra quitada, e a diferença fica registrada com origem própria, sem se confundir com desconto dado aqui.
-- Só acréscimo: o valor padrão mantém todo registro atual como está. Sem backfill, sem mudar RLS, permissão ou índice.
BEGIN;

ALTER TABLE "financial_title_abatements"
  ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'standard';

ALTER TABLE "financial_title_abatements"
  ADD CONSTRAINT "financial_title_abatements_origin_check"
  CHECK (origin IN ('standard', 'legacy') AND (origin = 'standard' OR reverses_abatement_id IS NULL));

-- A trava nova entra antes de a coluna aceitar vazio, na mesma transação: na origem normal o autor segue obrigatório.
ALTER TABLE "financial_title_abatements"
  ADD CONSTRAINT "financial_title_abatements_author_check"
  CHECK (created_by IS NOT NULL OR origin = 'legacy');

ALTER TABLE "financial_title_abatements"
  ALTER COLUMN "created_by" DROP NOT NULL;

COMMIT;

-- ROLLBACK (manual; a primeira linha recusa sozinha se já houver diferença do sistema antigo sem autor):
-- BEGIN;
-- ALTER TABLE "financial_title_abatements" ALTER COLUMN "created_by" SET NOT NULL;
-- ALTER TABLE "financial_title_abatements" DROP CONSTRAINT "financial_title_abatements_author_check";
-- ALTER TABLE "financial_title_abatements" DROP CONSTRAINT "financial_title_abatements_origin_check";
-- ALTER TABLE "financial_title_abatements" DROP COLUMN "origin";
-- COMMIT;
