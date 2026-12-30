-- O reparo suspende as diárias mesmo quando outra causa já está aberta.
-- Os períodos e as regras de acesso existentes são preservados.
BEGIN;

CREATE UNIQUE INDEX "impound_daily_suspensions_open_repair_key"
  ON "impound_daily_suspensions" ("tenant_id", "process_id")
  WHERE "ended_at" IS NULL AND "reason" = 'REPAIR_EXIT';

CREATE UNIQUE INDEX "impound_daily_suspensions_open_other_key"
  ON "impound_daily_suspensions" ("tenant_id", "process_id")
  WHERE "ended_at" IS NULL AND "reason" <> 'REPAIR_EXIT';

DROP INDEX "impound_daily_suspensions_open_idem_key";
ALTER INDEX "impound_daily_suspensions_open_other_key"
  RENAME TO "impound_daily_suspensions_open_idem_key";

COMMIT;
