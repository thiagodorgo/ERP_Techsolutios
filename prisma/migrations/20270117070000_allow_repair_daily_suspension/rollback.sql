-- Fechar normalmente uma das suspensões antes de voltar quando as duas estiverem abertas.
-- A criação do índice antigo valida essa condição antes de remover os índices novos.
BEGIN;

CREATE UNIQUE INDEX "impound_daily_suspensions_open_all_rollback_key"
  ON "impound_daily_suspensions" ("tenant_id", "process_id")
  WHERE "ended_at" IS NULL;

DROP INDEX "impound_daily_suspensions_open_repair_key";
DROP INDEX "impound_daily_suspensions_open_idem_key";
ALTER INDEX "impound_daily_suspensions_open_all_rollback_key"
  RENAME TO "impound_daily_suspensions_open_idem_key";

COMMIT;
