BEGIN;

-- B-LEG-M02-08 — ações append-only das fotos de reparo da reapresentação pela autoridade (listar, enviar,
-- baixar). Decisão do dono de 04/12 (A-02 do PR #722). Só ALARGA o CHECK: nenhuma linha existente deixa de
-- satisfazê-lo. O payload continua na allowlist de portal_access_logs: sem path, bucket, storage_key, nome de
-- arquivo, attachmentId, opaqueRef ou conteúdo.
-- Reverter (só se nenhuma linha usar as 3 ações novas):
--   ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
--   ALTER TABLE "portal_access_logs" ADD CONSTRAINT "portal_access_logs_action_chk" CHECK ("action" IN (
--     'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN', 'REMOVAL_REQUESTED',
--     'RELEASE_DECIDED', 'PHOTO_VIEWED', 'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED',
--     'CUSTODY_DOCUMENT_DOWNLOADED'));
ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
ALTER TABLE "portal_access_logs"
  ADD CONSTRAINT "portal_access_logs_action_chk"
  CHECK ("action" IN (
    'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN',
    'REMOVAL_REQUESTED', 'RELEASE_DECIDED', 'PHOTO_VIEWED',
    'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED', 'CUSTODY_DOCUMENT_DOWNLOADED',
    'REPAIR_PHOTO_LISTED', 'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED'
  ));

COMMIT;
