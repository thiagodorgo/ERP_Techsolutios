-- B-LEG-M02-05 (vfd-013, D-MIG-FOTO-INVALIDA-NAO-APAGA) — a foto da vistoria não se apaga: ela é invalidada.
-- A regra de estado de `attachments` passa a aceitar 'invalidated'. Migração ADITIVA: só AMPLIA o conjunto de
-- valores aceitos (os quatro anteriores continuam valendo, nenhuma linha muda, nenhuma coluna sai). Motivo, autor e
-- data da invalidação vivem no `metadata` da linha e no evento PHOTO_INVALIDATED da cadeia de custódia.
-- Duas sentenças → BEGIN/COMMIT explícitos (D-MIGRACAO-COM-TRANSACAO-EXPLICITA); drill por prefixo em
-- tests/impound-photo-invalidation-migration-drill-db.test.ts.
BEGIN;

ALTER TABLE "attachments" DROP CONSTRAINT "attachments_status_check";

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_status_check"
    CHECK ("status" IN ('stored', 'rejected', 'scan_failed', 'pending_review', 'invalidated'));

COMMIT;
