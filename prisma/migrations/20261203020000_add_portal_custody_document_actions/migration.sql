BEGIN;

-- B-LEG-M02-07A — ações append-only do portal da autoridade. O payload continua na allowlist
-- de portal_access_logs: sem path, bucket, storage_key, nome de arquivo ou conteúdo.
ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
ALTER TABLE "portal_access_logs"
  ADD CONSTRAINT "portal_access_logs_action_chk"
  CHECK ("action" IN (
    'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN',
    'REMOVAL_REQUESTED', 'RELEASE_DECIDED', 'PHOTO_VIEWED',
    'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED', 'CUSTODY_DOCUMENT_DOWNLOADED'
  ));

COMMIT;
