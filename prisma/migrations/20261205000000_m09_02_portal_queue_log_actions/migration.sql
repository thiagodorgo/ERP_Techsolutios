BEGIN;

-- B-LEG-M09-02 — filas só-leitura do portal da autoridade (Em Pátio, Liberados, Outros Destinos, Oficial de
-- Justiça, Veículos a Apresentar + metadados em QUEUE_LISTED; contadores do painel em DASHBOARD_VIEWED).
-- Padrão da casa (20260848..20261204): DROP+ADD do CHECK com a lista COMPLETA — os 14 valores vigentes
-- (medidos em 20261204100000_add_portal_repair_photo_actions) + os 2 novos. Nenhuma linha existente deixa de
-- satisfazer a constraint (alargamento puro; nenhuma coluna criada/alterada/removida).
-- O payload segue a allowlist de portal_access_logs (§2.8): sem placa, unitId, PII, path, bucket,
-- storage_key, attachmentId, opaqueRef ou conteúdo — só credKey (HMAC), ip_hash e outcome.
-- Reverter (só se nenhuma linha usar as 2 ações novas):
--   ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
--   ALTER TABLE "portal_access_logs" ADD CONSTRAINT "portal_access_logs_action_chk" CHECK ("action" IN (
--     'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN', 'REMOVAL_REQUESTED',
--     'RELEASE_DECIDED', 'PHOTO_VIEWED', 'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED',
--     'CUSTODY_DOCUMENT_DOWNLOADED', 'REPAIR_PHOTO_LISTED', 'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED'));
ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
ALTER TABLE "portal_access_logs"
  ADD CONSTRAINT "portal_access_logs_action_chk"
  CHECK ("action" IN (
    'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN',
    'REMOVAL_REQUESTED', 'RELEASE_DECIDED', 'PHOTO_VIEWED',
    'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED', 'CUSTODY_DOCUMENT_DOWNLOADED',
    'REPAIR_PHOTO_LISTED', 'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED',
    'QUEUE_LISTED', 'DASHBOARD_VIEWED'
  ));

COMMIT;
