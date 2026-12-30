BEGIN;

ALTER TABLE "maintenance_orders"
  ADD COLUMN "expense_item_id" UUID,
  ADD CONSTRAINT "maintenance_orders_expense_item_fkey"
    FOREIGN KEY ("tenant_id", "expense_item_id")
    REFERENCES "expense_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "maintenance_orders_tenant_expense_item_key"
  ON "maintenance_orders"("tenant_id", "expense_item_id");

ALTER TABLE "expense_items"
  DROP CONSTRAINT "expense_items_fleet_effect_pair_check",
  ADD CONSTRAINT "expense_items_fleet_effect_pair_check" CHECK (
    ("fleet_effect_kind" IS NULL AND "fleet_effect_id" IS NULL)
    OR ("fleet_effect_kind" IS NOT NULL
      AND "fleet_effect_kind" IN ('fuel_log', 'damage', 'maintenance_order')
      AND "fleet_effect_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "expense_items_maintenance_effect_category_check" CHECK (
    "fleet_effect_kind" IS NULL OR ("fleet_effect_kind" = 'maintenance_order') = ("category_key" = 'maintenance')
  );

COMMIT;
