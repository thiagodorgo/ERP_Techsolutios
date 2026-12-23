-- B-CORRECAO-DEPOIS-DA-SAIDA — a data de entrada que vale para a COBRANÇA fica guardada quando a entrada é corrigida com a
-- passagem já encerrada. As duas colunas nascem vazias: correção antiga não é reinterpretada e nenhuma linha muda.
-- RLS: impound_processes já tem isolamento por organização; nenhuma política muda.
-- Rollback:
--   ALTER TABLE "impound_processes" DROP CONSTRAINT "impound_processes_billing_entry_lock_check",
--     DROP COLUMN "billing_entry_locked_at", DROP COLUMN "billing_entered_at";
BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "billing_entry_locked_at" TIMESTAMPTZ(6),
  ADD COLUMN "billing_entered_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "impound_processes_billing_entry_lock_check"
    CHECK ("billing_entry_locked_at" IS NOT NULL OR "billing_entered_at" IS NULL);

COMMIT;
