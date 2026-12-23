-- B-LEG-M08-10C — consulta externa: o que a busca fez (application, contacts_added), a chamada ligada à reserva
-- (reservation_id; transição única, Emenda 1 §E1.1) e a reserva com o processo (registro antes da chamada, §E1.2).
-- Aditiva: sem UPDATE/DELETE de dado, sem tabela nova. Os CHECK NOT VALID valem só para linha nova.
-- Sem FK de external_lookup_calls.reservation_id para reservas, de propósito (o drill do pai derruba a tabela de reservas).
-- Volta (só o que este bloco criou):
--   DROP INDEX "external_lookup_calls_answered_reservation_key";
--   ALTER TABLE "external_lookup_calls" DROP CONSTRAINT "external_lookup_calls_reservation_id_required_chk", DROP CONSTRAINT "external_lookup_calls_contacts_added_chk", DROP CONSTRAINT "external_lookup_calls_application_chk", DROP COLUMN "reservation_id", DROP COLUMN "contacts_added", DROP COLUMN "application";
--   ALTER TABLE "external_lookup_reservations" DROP CONSTRAINT "external_lookup_reservations_tenant_id_process_id_fkey", DROP CONSTRAINT "external_lookup_reservations_process_required_chk", DROP COLUMN "process_id";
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

CREATE UNIQUE INDEX "external_lookup_calls_answered_reservation_key"
  ON "external_lookup_calls" ("tenant_id", "reservation_id")
  WHERE "reservation_id" IS NOT NULL AND "status" IN ('FOUND', 'NOT_FOUND');

ALTER TABLE "external_lookup_reservations" ADD COLUMN "process_id" UUID;
ALTER TABLE "external_lookup_reservations"
  ADD CONSTRAINT "external_lookup_reservations_process_required_chk" CHECK ("process_id" IS NOT NULL) NOT VALID,
  ADD CONSTRAINT "external_lookup_reservations_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
