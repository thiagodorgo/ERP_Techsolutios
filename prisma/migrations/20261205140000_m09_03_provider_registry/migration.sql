BEGIN;

-- B-LEG-M09-03a — Unique parcial: um usuário ativo só pode ter UM vínculo de motorista ativo
-- Evita que from-user crie duplicatas em corrida; o unique parcial atua como trava de aplicação
-- além da idempotência resource_state no repositório.
CREATE UNIQUE INDEX IF NOT EXISTS tow_drivers_user_active_key
  ON tow_drivers (tenant_id, user_id)
  WHERE user_id IS NOT NULL AND is_active = TRUE;

-- B-LEG-M09-03a — CHECK: motorista e sua viatura usual DEVEM pertencer ao mesmo prestador.
-- O CHECK é aplicado em nível de linha (row-level): só dispara quando AMBOS os campos estão preenchidos.
-- Se um dos dois for NULL, o CHECK não restringe (motorista sem viatura ou sem prestador é permitido).
ALTER TABLE tow_drivers
  ADD CONSTRAINT tow_drivers_supplier_vehicle_match
  CHECK (
    supplier_id IS NULL
    OR usual_vehicle_id IS NULL
    OR supplier_id = (
      SELECT pv.supplier_id
      FROM provider_vehicles pv
      WHERE pv.id = tow_drivers.usual_vehicle_id
        AND pv.tenant_id = tow_drivers.tenant_id
    )
  );

COMMIT;
