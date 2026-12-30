BEGIN;

ALTER TABLE checklist_runs
  ADD COLUMN collection_odometer_state jsonb,
  ADD COLUMN collection_fuel_state jsonb;

COMMIT;
