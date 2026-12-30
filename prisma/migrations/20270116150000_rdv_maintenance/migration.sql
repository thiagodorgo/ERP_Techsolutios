BEGIN;

ALTER TABLE "expense_items"
  ADD COLUMN "maintenance_description" TEXT,
  DROP CONSTRAINT "expense_items_fleet_fields_by_category_check",
  ADD CONSTRAINT "expense_items_fleet_fields_by_category_check" CHECK (
    ("category_key" = 'fuel' OR "fuel_liters" IS NULL)
    AND ("category_key" IN ('fuel', 'maintenance') OR "odometer_km" IS NULL)
    AND ("category_key" = 'damage' OR "damage_description" IS NULL)
    AND ("category_key" = 'maintenance' OR "maintenance_description" IS NULL)
  );

COMMIT;
