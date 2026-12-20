BEGIN;

ALTER TABLE "expense_items"
  ADD COLUMN "vehicle_id" UUID,
  ADD COLUMN "fuel_liters" DECIMAL(20,6),
  ADD COLUMN "odometer_km" DECIMAL(20,6),
  ADD COLUMN "damage_description" TEXT,
  ADD COLUMN "fleet_effect_kind" TEXT,
  ADD COLUMN "fleet_effect_id" UUID;

ALTER TABLE "expense_items"
  ADD CONSTRAINT "expense_items_vehicle_fkey"
    FOREIGN KEY ("tenant_id", "vehicle_id")
    REFERENCES "vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "expense_items_fleet_fields_by_category_check" CHECK (
    ("category_key" = 'fuel' OR ("fuel_liters" IS NULL AND "odometer_km" IS NULL))
    AND ("category_key" = 'damage' OR "damage_description" IS NULL)
  ),
  ADD CONSTRAINT "expense_items_fleet_effect_pair_check" CHECK (
    ("fleet_effect_kind" IS NULL AND "fleet_effect_id" IS NULL)
    OR ("fleet_effect_kind" IN ('fuel_log', 'damage') AND "fleet_effect_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "expense_items_fuel_liters_positive_check" CHECK (
    "fuel_liters" IS NULL OR "fuel_liters" > 0
  ),
  ADD CONSTRAINT "expense_items_odometer_nonnegative_check" CHECK (
    "odometer_km" IS NULL OR "odometer_km" >= 0
  );

CREATE INDEX "expense_items_tenant_vehicle_idx"
  ON "expense_items"("tenant_id", "vehicle_id");

CREATE UNIQUE INDEX "expense_items_tenant_effect_unique"
  ON "expense_items"("tenant_id", "fleet_effect_kind", "fleet_effect_id")
  WHERE "fleet_effect_id" IS NOT NULL;

COMMIT;

-- down (rollback manual, na ordem inversa; não é aplicado pelo `migrate deploy`):
--   DROP INDEX IF EXISTS "expense_items_tenant_effect_unique";
--   DROP INDEX IF EXISTS "expense_items_tenant_vehicle_idx";
--   ALTER TABLE "expense_items" DROP CONSTRAINT IF EXISTS "expense_items_odometer_nonnegative_check", DROP CONSTRAINT IF EXISTS "expense_items_fuel_liters_positive_check", DROP CONSTRAINT IF EXISTS "expense_items_fleet_effect_pair_check", DROP CONSTRAINT IF EXISTS "expense_items_fleet_fields_by_category_check", DROP CONSTRAINT IF EXISTS "expense_items_vehicle_fkey";
--   ALTER TABLE "expense_items" DROP COLUMN IF EXISTS "fleet_effect_id", DROP COLUMN IF EXISTS "fleet_effect_kind", DROP COLUMN IF EXISTS "damage_description", DROP COLUMN IF EXISTS "odometer_km", DROP COLUMN IF EXISTS "fuel_liters", DROP COLUMN IF EXISTS "vehicle_id";
