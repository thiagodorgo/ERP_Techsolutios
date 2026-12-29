BEGIN;

-- B-LEG-M10-02a — a autoridade confirma que o guincho chegou ao local. É um fato próprio, separado do check-in do
-- motorista (field_dispatches.arrived_at): não muda o estado do despacho nem o da OS. Linhas antigas ficam sem confirmação.
ALTER TABLE "authority_removal_requests"
  ADD COLUMN "authority_arrival_confirmed_at" TIMESTAMPTZ(6),
  ADD COLUMN "authority_arrival_confirmed_by" UUID,
  ADD CONSTRAINT "authority_removal_requests_arrival_confirmation_pair_chk"
    CHECK (("authority_arrival_confirmed_at" IS NULL) = ("authority_arrival_confirmed_by" IS NULL)),
  ADD CONSTRAINT "authority_removal_requests_arrival_confirmer_fk"
    FOREIGN KEY ("tenant_id", "authority_arrival_confirmed_by")
    REFERENCES "authority_credentials" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A trilha de acesso do portal ganha a ação da confirmação. Lista completa: as 24 vigentes
-- (20270108085700_m03_07_owner_payment_actions) e a nova; nenhuma linha existente deixa de valer.
ALTER TABLE "portal_access_logs"
  DROP CONSTRAINT "portal_access_logs_action_chk",
  ADD CONSTRAINT "portal_access_logs_action_chk" CHECK ("action" IN (
    'CHALLENGE_ISSUED', 'LOOKUP', 'DOSSIER_VIEWED', 'RELEASE_REQUESTED', 'LOGIN',
    'REMOVAL_REQUESTED', 'RELEASE_DECIDED', 'PHOTO_VIEWED', 'CUSTODY_DOCUMENT_UPLOADED',
    'CUSTODY_DOCUMENT_LISTED', 'CUSTODY_DOCUMENT_DOWNLOADED', 'REPAIR_PHOTO_LISTED',
    'REPAIR_PHOTO_UPLOADED', 'REPAIR_PHOTO_DOWNLOADED', 'QUEUE_LISTED', 'DASHBOARD_VIEWED',
    'LOCATION_NOTICE_ACCEPTED', 'ACCESS_LINK_REDEEMED', 'EXTERNAL_STATUS_QUERIED',
    'PAYMENT_PROJECTED', 'PAYMENT_INTENT_REQUESTED', 'PAYMENT_REQUERY_REQUESTED',
    'PAYMENT_CONFIRMED_VIEWED', 'PAYER_RECORDED', 'REMOVAL_ARRIVAL_CONFIRMED'
  ));

COMMIT;
