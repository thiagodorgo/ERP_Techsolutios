BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "fuel_logs"
  ADD COLUMN "payment_mode" TEXT NOT NULL DEFAULT 'not_informed',
  ADD COLUMN "payment_due_date" DATE,
  ADD CONSTRAINT "fuel_logs_payment_mode_check" CHECK ("payment_mode" IN ('on_account', 'paid_now', 'fleet_card', 'internal', 'expense_report', 'not_informed'));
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
--   ALTER TABLE "fuel_logs" DROP CONSTRAINT IF EXISTS "fuel_logs_payment_mode_check";
--   ALTER TABLE "fuel_logs" DROP COLUMN IF EXISTS "payment_due_date";
--   ALTER TABLE "fuel_logs" DROP COLUMN IF EXISTS "payment_mode";
--   DROP INDEX IF EXISTS "maintenance_order_items_client_action_key";
--   ALTER TABLE "maintenance_order_items" DROP CONSTRAINT IF EXISTS "maintenance_order_items_client_action_pair_check";
--   ALTER TABLE "maintenance_order_items" DROP COLUMN IF EXISTS "client_action_fingerprint";
--   ALTER TABLE "maintenance_order_items" DROP COLUMN IF EXISTS "client_action_id";
