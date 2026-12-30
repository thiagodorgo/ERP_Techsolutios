BEGIN;
ALTER TABLE "maintenance_orders" ADD COLUMN "budget_due_date" DATE;
COMMIT;
