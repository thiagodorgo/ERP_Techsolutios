BEGIN;

CREATE TABLE vehicle_last_positions (
  tenant_id uuid NOT NULL,
  vehicle_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_meters double precision CHECK (accuracy_meters >= 0),
  fix_time timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, vehicle_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES vehicle_tracking_bindings(tenant_id, id) ON DELETE RESTRICT
);
ALTER TABLE vehicle_last_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_last_positions FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_last_positions_tenant ON vehicle_last_positions
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
