BEGIN;

-- B-LEG-M09-03a — Unique parcial: um usuário ativo só pode ter UM vínculo de motorista ativo
CREATE UNIQUE INDEX IF NOT EXISTS tow_drivers_user_active_key
  ON tow_drivers (tenant_id, user_id)
  WHERE user_id IS NOT NULL AND is_active = TRUE;

-- B-LEG-M09-03a — Trigger: motorista e sua viatura usual DEVEM pertencer ao mesmo prestador.
-- PostgreSQL não aceita subquery em CHECK constraint; usamos trigger BEFORE INSERT OR UPDATE.
CREATE OR REPLACE FUNCTION check_tow_driver_vehicle_supplier()
RETURNS trigger AS $$
BEGIN
  IF NEW.supplier_id IS NOT NULL AND NEW.usual_vehicle_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM provider_vehicles pv
      WHERE pv.id = NEW.usual_vehicle_id
        AND pv.tenant_id = NEW.tenant_id
        AND pv.supplier_id = NEW.supplier_id
    ) THEN
      RAISE EXCEPTION 'tow driver supplier (%) must match usual vehicle supplier', NEW.supplier_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_check_tow_driver_vehicle_supplier ON tow_drivers;
CREATE TRIGGER trg_check_tow_driver_vehicle_supplier
  BEFORE INSERT OR UPDATE ON tow_drivers
  FOR EACH ROW EXECUTE FUNCTION check_tow_driver_vehicle_supplier();

COMMIT;
