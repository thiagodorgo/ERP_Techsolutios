BEGIN;

ALTER TABLE "checklist_runs"
  ADD COLUMN "collection_odometer_km" INTEGER,
  ADD COLUMN "collection_fuel_level" TEXT,
  ADD COLUMN "collection_odometer_action_id" TEXT,
  ADD COLUMN "collection_fuel_action_id" TEXT,
  ADD CONSTRAINT "checklist_runs_collection_odometer_check" CHECK ("collection_odometer_km" >= 0),
  ADD CONSTRAINT "checklist_runs_collection_fuel_check"
    CHECK ("collection_fuel_level" IN ('empty', 'quarter', 'half', 'three_quarters', 'full')),
  ADD CONSTRAINT "checklist_runs_collection_instruments_role_check" CHECK (
    ("collection_odometer_km" IS NULL AND "collection_fuel_level" IS NULL
      AND "collection_odometer_action_id" IS NULL AND "collection_fuel_action_id" IS NULL)
    OR COALESCE(
      "role" = 'collection'
      OR (("role" IS NULL OR "role" = 'generic') AND "execution_template_type" = 'towing_collection'),
      FALSE
    )
  );

COMMIT;
