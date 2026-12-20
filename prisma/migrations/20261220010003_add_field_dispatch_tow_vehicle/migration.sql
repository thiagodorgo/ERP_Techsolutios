BEGIN;

ALTER TABLE field_dispatches
  ADD COLUMN tow_vehicle_id uuid;

ALTER TABLE field_dispatches
  ADD CONSTRAINT field_dispatches_tenant_id_tow_vehicle_id_fkey
  FOREIGN KEY (tenant_id, tow_vehicle_id)
  REFERENCES vehicles (tenant_id, id)
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

CREATE INDEX field_dispatches_tenant_id_tow_vehicle_id_status_idx
  ON field_dispatches (tenant_id, tow_vehicle_id, status);

COMMIT;
