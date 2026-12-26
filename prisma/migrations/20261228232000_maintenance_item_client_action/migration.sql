BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "maintenance_order_items"
  ADD COLUMN "client_action_id" UUID,
  ADD COLUMN "client_action_fingerprint" CHAR(64);
ALTER TABLE "maintenance_order_items" ADD CONSTRAINT "maintenance_order_items_client_action_pair_check"
  CHECK (("client_action_id" IS NULL) = ("client_action_fingerprint" IS NULL));
CREATE UNIQUE INDEX "maintenance_order_items_client_action_key"
  ON "maintenance_order_items" ("tenant_id", "client_action_id")
  WHERE "client_action_id" IS NOT NULL;
COMMIT;

-- ROLLBACK manual:
--   DROP INDEX IF EXISTS "maintenance_order_items_client_action_key";
--   ALTER TABLE "maintenance_order_items" DROP CONSTRAINT IF EXISTS "maintenance_order_items_client_action_pair_check";
--   ALTER TABLE "maintenance_order_items" DROP COLUMN IF EXISTS "client_action_fingerprint";
--   ALTER TABLE "maintenance_order_items" DROP COLUMN IF EXISTS "client_action_id";
