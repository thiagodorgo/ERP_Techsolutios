-- B-LEG-M12-12C — data de entrada DECLARADA na criação do processo (item t4-07 da Tela 4, Lote Cadastros 03/12).
-- Aditiva, anulável, SEM DEFAULT e SEM NOT NULL: nenhum processo existente muda de comportamento.
-- A coluna NAO alimenta os varredores: diárias (charge-prisma.repository.ts listAccrualCandidates) e
-- notificações (impound.notifications-prisma.repository.ts) leem entered_at. declared_entered_at vira
-- entered_at na transição IN_REMOVAL -> RECEPTION.
-- A tabela já tem RLS ENABLE+FORCE (política por linha), preservada por esta alteração aditiva.
BEGIN;

ALTER TABLE "impound_processes"
  ADD COLUMN "declared_entered_at" TIMESTAMPTZ(6);

COMMIT;
