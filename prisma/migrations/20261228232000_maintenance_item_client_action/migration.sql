BEGIN;
ALTER TABLE "maintenance_order_items"
  ADD COLUMN "client_action_id" UUID,
  ADD COLUMN "client_action_fingerprint" CHAR(64);
CREATE UNIQUE INDEX "maintenance_order_items_client_action_key"
  ON "maintenance_order_items" ("tenant_id", "client_action_id")
  WHERE "client_action_id" IS NOT NULL;
COMMIT;
