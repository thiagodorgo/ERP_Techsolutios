BEGIN;
ALTER TABLE "authority_credentials" ADD COLUMN "agent_phone" TEXT;
ALTER TABLE "authority_credentials" ADD COLUMN "agent_email" TEXT;
ALTER TABLE "authority_credentials" ADD COLUMN "access_status" TEXT NOT NULL DEFAULT 'PASSWORD_SET';
ALTER TABLE "authority_credentials" ALTER COLUMN "access_status" SET DEFAULT 'AWAITING_SEND';
ALTER TABLE "authority_credentials" ADD CONSTRAINT "authority_credentials_access_status_chk"
  CHECK ("access_status" IN ('AWAITING_SEND', 'LINK_SENT', 'PASSWORD_SET'));
CREATE TABLE "authority_credential_access_links" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "credential_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "sent_at" TIMESTAMPTZ(6),
  "used_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "authority_credential_access_links_credential_fk" FOREIGN KEY ("tenant_id", "credential_id")
    REFERENCES "authority_credentials"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "authority_credential_access_links_token_hash_key" UNIQUE ("token_hash")
);
CREATE INDEX "authority_credential_access_links_tenant_credential_idx" ON "authority_credential_access_links"("tenant_id", "credential_id");
ALTER TABLE "authority_credential_access_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "authority_credential_access_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY "authority_credential_access_links_tenant_isolation" ON "authority_credential_access_links"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "portal_access_logs" DROP CONSTRAINT IF EXISTS "portal_access_logs_action_chk";
ALTER TABLE "portal_access_logs" ADD CONSTRAINT "portal_access_logs_action_chk" CHECK ("action" IN (
  'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN',
  'REMOVAL_REQUESTED', 'RELEASE_DECIDED', 'PHOTO_VIEWED', 'CUSTODY_DOCUMENT_UPLOADED',
  'CUSTODY_DOCUMENT_LISTED', 'CUSTODY_DOCUMENT_DOWNLOADED', 'REPAIR_PHOTO_LISTED',
  'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED', 'QUEUE_LISTED', 'DASHBOARD_VIEWED',
  'LOCATION_NOTICE_ACCEPTED', 'ACCESS_LINK_REDEEMED'
));
COMMIT;
-- Rollback manual, somente com backup e sem registros ACCESS_LINK_REDEEMED:
-- BEGIN;
-- ALTER TABLE "portal_access_logs" DROP CONSTRAINT "portal_access_logs_action_chk";
-- ALTER TABLE "portal_access_logs" ADD CONSTRAINT "portal_access_logs_action_chk" CHECK ("action" IN ('CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN', 'REMOVAL_REQUESTED', 'RELEASE_DECIDED', 'PHOTO_VIEWED', 'CUSTODY_DOCUMENT_UPLOADED', 'CUSTODY_DOCUMENT_LISTED', 'CUSTODY_DOCUMENT_DOWNLOADED', 'REPAIR_PHOTO_LISTED', 'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED', 'QUEUE_LISTED', 'DASHBOARD_VIEWED', 'LOCATION_NOTICE_ACCEPTED'));
-- DROP TABLE "authority_credential_access_links";
-- ALTER TABLE "authority_credentials" DROP CONSTRAINT "authority_credentials_access_status_chk", DROP COLUMN "access_status", DROP COLUMN "agent_email", DROP COLUMN "agent_phone";
-- COMMIT;
