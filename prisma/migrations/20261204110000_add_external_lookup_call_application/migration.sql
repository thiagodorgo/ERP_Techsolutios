BEGIN;

ALTER TABLE "external_lookup_calls"
  ADD COLUMN "application" TEXT,
  ADD COLUMN "contacts_added" INTEGER,
  ADD COLUMN "reservation_id" UUID;

ALTER TABLE "external_lookup_calls"
  ADD CONSTRAINT "external_lookup_calls_application_chk" CHECK (
    "application" IS NULL OR ("status" = 'FOUND' AND "application" IN ('OWNER_CREATED','OWNER_LINKED','CONTACTS_MERGED','SUGGESTION_MISMATCH','SUGGESTION_UNCONFIRMED','NOT_APPLIED'))
  ),
  ADD CONSTRAINT "external_lookup_calls_contacts_added_chk" CHECK ("contacts_added" IS NULL OR "contacts_added" >= 0),
  ADD CONSTRAINT "external_lookup_calls_reservation_id_required_chk" CHECK ("reservation_id" IS NOT NULL) NOT VALID;

CREATE UNIQUE INDEX "external_lookup_calls_answered_reservation_uq"
  ON "external_lookup_calls" ("tenant_id", "reservation_id")
  WHERE "reservation_id" IS NOT NULL AND "status" IN ('FOUND', 'NOT_FOUND');

ALTER TABLE "external_lookup_reservations" ADD COLUMN "process_id" UUID;
ALTER TABLE "external_lookup_reservations"
  ADD CONSTRAINT "external_lookup_reservations_process_required_chk" CHECK ("process_id" IS NOT NULL) NOT VALID,
  ADD CONSTRAINT "external_lookup_reservations_process_fk" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes" ("tenant_id", "id") ON DELETE RESTRICT;

COMMIT;
