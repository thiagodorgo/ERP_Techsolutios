-- Rollback manual, somente quando autorizado (perde os dados das colunas novas):
-- DROP INDEX "service_quotes_client_action_key";
-- DROP INDEX "service_quotes_tenant_id_yard_id_idx";
-- ALTER TABLE "service_quotes" DROP CONSTRAINT "service_quotes_tenant_id_yard_id_fkey";
-- ALTER TABLE "service_quotes" DROP COLUMN "vehicle_plate",
--   DROP COLUMN "vehicle_model",
--   DROP COLUMN "vehicle_color",
--   DROP COLUMN "owner_name",
--   DROP COLUMN "yard_id",
--   DROP COLUMN "service_address",
--   DROP COLUMN "service_city",
--   DROP COLUMN "service_state",
--   DROP COLUMN "service_zip_code",
--   DROP COLUMN "service_latitude",
--   DROP COLUMN "service_longitude",
--   DROP COLUMN "destination_address",
--   DROP COLUMN "destination_city",
--   DROP COLUMN "destination_state",
--   DROP COLUMN "destination_zip_code",
--   DROP COLUMN "destination_latitude",
--   DROP COLUMN "destination_longitude",
--   DROP COLUMN "activation_mode",
--   DROP COLUMN "rejection_reason",
--   DROP COLUMN "rejected_by",
--   DROP COLUMN "rejected_at",
--   DROP COLUMN "client_action_id",
--   DROP COLUMN "client_action_hash",
--   DROP COLUMN "version";

BEGIN;
ALTER TABLE "service_quotes"
  ADD COLUMN "vehicle_plate" TEXT,
  ADD COLUMN "vehicle_model" TEXT,
  ADD COLUMN "vehicle_color" TEXT,
  ADD COLUMN "owner_name" TEXT,
  ADD COLUMN "yard_id" UUID,
  ADD COLUMN "service_address" TEXT,
  ADD COLUMN "service_city" TEXT,
  ADD COLUMN "service_state" TEXT,
  ADD COLUMN "service_zip_code" TEXT,
  ADD COLUMN "service_latitude" DECIMAL(10,7),
  ADD COLUMN "service_longitude" DECIMAL(10,7),
  ADD COLUMN "destination_address" TEXT,
  ADD COLUMN "destination_city" TEXT,
  ADD COLUMN "destination_state" TEXT,
  ADD COLUMN "destination_zip_code" TEXT,
  ADD COLUMN "destination_latitude" DECIMAL(10,7),
  ADD COLUMN "destination_longitude" DECIMAL(10,7),
  ADD COLUMN "activation_mode" TEXT,
  ADD COLUMN "rejection_reason" TEXT,
  ADD COLUMN "rejected_by" UUID,
  ADD COLUMN "rejected_at" TIMESTAMPTZ(6),
  ADD COLUMN "client_action_id" TEXT,
  ADD COLUMN "client_action_hash" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "service_quotes"
  ADD CONSTRAINT "service_quotes_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "service_quotes_tenant_id_yard_id_idx" ON "service_quotes"("tenant_id", "yard_id");
CREATE UNIQUE INDEX "service_quotes_client_action_key"
  ON "service_quotes"("tenant_id", "created_by", "client_action_id")
  WHERE "client_action_id" IS NOT NULL;
COMMIT;
