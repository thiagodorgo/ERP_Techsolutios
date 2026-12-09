-- Rollback manual (somente em banco descartável): DROP INDEX external_lookup_reservations_client_action_key;
-- ALTER TABLE external_lookup_reservations DROP COLUMN client_action_id;
-- ALTER TABLE external_lookup_calls DROP CONSTRAINT external_lookup_calls_vehicle_result_chk,
-- DROP CONSTRAINT external_lookup_calls_vehicle_application_chk,
-- DROP CONSTRAINT external_lookup_calls_lookup_kind_chk,
-- DROP COLUMN vehicle_result, DROP COLUMN vehicle_application, DROP COLUMN lookup_kind.
BEGIN;
ALTER TABLE "external_lookup_calls"
  ADD COLUMN "lookup_kind" TEXT NOT NULL DEFAULT 'OWNER',
  ADD COLUMN "vehicle_application" TEXT,
  ADD COLUMN "vehicle_result" JSONB;
ALTER TABLE "external_lookup_calls"
  ADD CONSTRAINT "external_lookup_calls_lookup_kind_chk" CHECK ("lookup_kind" IN ('OWNER','VEHICLE')),
  ADD CONSTRAINT "external_lookup_calls_vehicle_application_chk" CHECK ("vehicle_application" IS NULL OR ("lookup_kind" = 'VEHICLE' AND "status" = 'FOUND' AND "vehicle_application" IN ('FILLED','NO_EMPTY_FIELD','NOT_APPLIED'))),
  ADD CONSTRAINT "external_lookup_calls_vehicle_result_chk" CHECK ("vehicle_result" IS NULL OR ("lookup_kind" = 'VEHICLE' AND "status" = 'FOUND' AND jsonb_typeof("vehicle_result") = 'object'));
ALTER TABLE "external_lookup_reservations" ADD COLUMN "client_action_id" UUID;
CREATE UNIQUE INDEX "external_lookup_reservations_client_action_key"
  ON "external_lookup_reservations" ("tenant_id", "user_id", "client_action_id")
  WHERE "client_action_id" IS NOT NULL;
COMMIT;
