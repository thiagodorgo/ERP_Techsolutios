BEGIN;

-- B-GRAVE-LOC-GATE-AUTORIDADE — o "aviso de localização" do authority-portal (aceite versionado + censo 403 das
-- rotas de negócio). Duas colunas NULLABLE em authority_credentials (ausência ⇒ locationNoticeRequired=true) e o
-- ALARGAMENTO da allowlist de portal_access_logs.action com o 17º valor LOCATION_NOTICE_ACCEPTED (DROP+ADD do CHECK
-- com a lista COMPLETA — padrão da casa, não-destrutivo; nenhuma linha deixa de satisfazer, nenhuma coluna é
-- removida/alterada além das 2 adicionadas). Reverter (só se nenhuma linha usar a ação nova):
--   ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
--   ALTER TABLE "portal_access_logs" ADD CONSTRAINT "portal_access_logs_action_chk" CHECK ("action" IN (
--     'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN', 'REMOVAL_REQUESTED',
--     'RELEASE_DECIDED', 'PHOTO_VIEWED', 'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED',
--     'CUSTODY_DOCUMENT_DOWNLOADED', 'REPAIR_PHOTO_LISTED', 'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED',
--     'QUEUE_LISTED', 'DASHBOARD_VIEWED'));
ALTER TABLE "authority_credentials"
  ADD COLUMN "location_notice_version" TEXT;
ALTER TABLE "authority_credentials"
  ADD COLUMN "location_notice_accepted_at" TIMESTAMPTZ(6);

ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
ALTER TABLE "portal_access_logs"
  ADD CONSTRAINT "portal_access_logs_action_chk"
  CHECK ("action" IN (
    'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN',
    'REMOVAL_REQUESTED', 'RELEASE_DECIDED', 'PHOTO_VIEWED',
    'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED', 'CUSTODY_DOCUMENT_DOWNLOADED',
    'REPAIR_PHOTO_LISTED', 'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED',
    'QUEUE_LISTED', 'DASHBOARD_VIEWED', 'LOCATION_NOTICE_ACCEPTED'
  ));

COMMIT;