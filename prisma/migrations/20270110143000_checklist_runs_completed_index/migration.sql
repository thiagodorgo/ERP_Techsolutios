-- Painel de vistorias: as concluídas dos últimos 7 dias saem pelo índice, sem varrer o acervo importado.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE INDEX "checklist_runs_tenant_id_completed_at_idx" ON "checklist_runs" ("tenant_id", "completed_at");
COMMIT;
