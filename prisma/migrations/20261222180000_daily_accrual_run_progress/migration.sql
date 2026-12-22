-- B-GRV-VARREDURA-DIARIA-500 (F1) — progresso da volta de diárias: de onde continuar, quem está com ela e o que falta.
-- Só acréscimo: seis colunas em `daily_accrual_runs`, nulas ou com padrão constante (metadado, sem reescrever a tabela).
-- A RLS (ENABLE e FORCE) e a política da tabela, de 20260838000000_add_charging, não mudam.
--   cursor_process_id  último processo visitado; é marcador, não vínculo (sem chave estrangeira)
--   lease_token/until  quem está com a volta e até quando (relógio do banco)
--   last_progress_at   ordem de justiça entre organizações
--   remaining_count    quantos processos faltavam quando a volta parou
--   slice_count        em quantas fatias a volta foi feita
-- `status` ganha o valor 'partial', validado na aplicação como os demais.
--
-- VOLTA ATRÁS: reverter o código. As colunas ficam sem uso e o INSERT da versão anterior segue valendo. Para retirá-las,
-- depois de revertido o código e com a tarefa de diárias parada (nenhuma diária lançada depende delas):
--   BEGIN;
--   UPDATE "daily_accrual_runs" SET "status" = 'failed', "finished_at" = now() WHERE "status" IN ('running', 'partial');
--   ALTER TABLE "daily_accrual_runs" DROP COLUMN "cursor_process_id", DROP COLUMN "lease_token", DROP COLUMN "lease_until",
--     DROP COLUMN "last_progress_at", DROP COLUMN "remaining_count", DROP COLUMN "slice_count";
--   COMMIT;
-- (o UPDATE precisa alcançar todas as organizações; sob a RLS forçada ele vale uma organização por vez.)

BEGIN;

ALTER TABLE "daily_accrual_runs"
  ADD COLUMN "cursor_process_id" UUID,
  ADD COLUMN "lease_token" UUID,
  ADD COLUMN "lease_until" TIMESTAMPTZ(6),
  ADD COLUMN "last_progress_at" TIMESTAMPTZ(6),
  ADD COLUMN "remaining_count" INTEGER,
  ADD COLUMN "slice_count" INTEGER NOT NULL DEFAULT 0;

COMMIT;
