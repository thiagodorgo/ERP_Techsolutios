BEGIN;

ALTER TABLE "service_catalog"
  ADD COLUMN "free_allowance" DECIMAL(20,6),
  ADD COLUMN "quantity_cap" DECIMAL(20,6);

ALTER TABLE "service_catalog"
  ADD CONSTRAINT "service_catalog_free_allowance_nonnegative"
    CHECK ("free_allowance" IS NULL OR "free_allowance" >= 0),
  ADD CONSTRAINT "service_catalog_quantity_cap_nonnegative"
    CHECK ("quantity_cap" IS NULL OR "quantity_cap" >= 0);

ALTER TABLE "tariffs"
  ADD COLUMN "billing_mode" TEXT;

ALTER TABLE "tariffs"
  ADD CONSTRAINT "tariffs_billing_mode_allowed"
    CHECK (
      "billing_mode" IS NULL
      OR "billing_mode" IN ('DAILY', 'UNIT', 'DISTANCE', 'HOURLY', 'AMOUNT')
    );

COMMIT;
