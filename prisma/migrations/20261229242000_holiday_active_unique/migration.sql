BEGIN;
DROP INDEX "holiday_dates_tenant_month_day_key";
CREATE UNIQUE INDEX "holiday_dates_tenant_scope_month_day_active_key" ON "holiday_dates" ("tenant_id", "scope", "month", "day") WHERE "is_active";
COMMIT;
