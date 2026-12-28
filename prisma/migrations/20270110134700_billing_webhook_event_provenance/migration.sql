BEGIN;

ALTER TABLE "billing_webhook_events"
  ADD COLUMN "provenance" TEXT NOT NULL DEFAULT 'webhook';

ALTER TABLE "billing_webhook_events"
  ADD CONSTRAINT "billing_webhook_events_provenance_check"
  CHECK ("provenance" = 'webhook' OR ("provenance" = 'stripe_api' AND NOT "signature_ok"));

COMMIT;
