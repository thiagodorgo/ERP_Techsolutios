BEGIN;

ALTER TABLE "users" ADD COLUMN "ui_preferences" JSONB;
ALTER TABLE "parties" ADD COLUMN "notes" TEXT;
ALTER TABLE "party_documents" ADD COLUMN "valid_to" TIMESTAMPTZ(6);
ALTER TABLE "party_kinds" ADD COLUMN "ended_at" TIMESTAMPTZ(6);

COMMIT;
