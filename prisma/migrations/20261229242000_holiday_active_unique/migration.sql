BEGIN;
DROP INDEX "holiday_dates_tenant_month_day_key";
CREATE UNIQUE INDEX "holiday_dates_tenant_scope_month_day_active_key" ON "holiday_dates" ("tenant_id", "scope", "month", "day") WHERE "is_active" AND "tenant_id" IS NOT NULL;
DROP INDEX "holiday_dates_global_month_day_key";
CREATE UNIQUE INDEX "holiday_dates_global_scope_month_day_active_key"
  ON "holiday_dates" ("scope", "month", "day") WHERE "is_active" AND "tenant_id" IS NULL;
COMMIT;
