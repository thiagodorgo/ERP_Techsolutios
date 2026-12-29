BEGIN;

ALTER TABLE damages
  ADD CONSTRAINT damages_tenant_id_vehicle_key UNIQUE (tenant_id, id, vehicle_id);

ALTER TABLE maintenance_orders
  ADD COLUMN damage_id uuid,
  ADD CONSTRAINT maintenance_orders_damage_fkey
    FOREIGN KEY (tenant_id, damage_id, vehicle_id)
    REFERENCES damages (tenant_id, id, vehicle_id)
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX maintenance_orders_damage_idx ON maintenance_orders (tenant_id, damage_id);

COMMIT;
