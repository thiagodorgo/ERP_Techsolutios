BEGIN;

ALTER TABLE "maintenance_orders"
  ADD COLUMN "next_due_odometer" INTEGER;

ALTER TABLE "maintenance_orders"
  ADD CONSTRAINT "maintenance_orders_next_due_odometer_nonnegative"
  CHECK ("next_due_odometer" IS NULL OR "next_due_odometer" >= 0);

CREATE INDEX "maintenance_orders_tenant_status_next_due_odometer_idx"
  ON "maintenance_orders" ("tenant_id", "status", "next_due_odometer");

COMMIT;
