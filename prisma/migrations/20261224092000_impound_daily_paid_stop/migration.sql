-- B-PAGOU-PARA-DIARIA — quem quita tudo para de dever diária. `daily_paid_stop_at` é o instante em que a conta parou;
-- `daily_paid_stop_recorded_at`, quando a parada foi gravada (diz quais recibos a sustentam, para o estorno).
-- As duas colunas nascem vazias: quitação antiga não é reinterpretada e nenhuma linha muda.
-- RLS: impound_processes já tem isolamento por organização; nenhuma política muda.
-- Rollback (antes, desligar a varredura de diárias: sem a parada ela voltaria a cobrar quem já quitou):
--   BEGIN;
--   ALTER TABLE "impound_processes" DROP CONSTRAINT "impound_processes_daily_paid_stop_check",
--     DROP COLUMN "daily_paid_stop_at", DROP COLUMN "daily_paid_stop_recorded_at";
--   COMMIT;
BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "daily_paid_stop_at" TIMESTAMPTZ(6),
  ADD COLUMN "daily_paid_stop_recorded_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "impound_processes_daily_paid_stop_check"
    CHECK (("daily_paid_stop_at" IS NULL) = ("daily_paid_stop_recorded_at" IS NULL));

COMMIT;
