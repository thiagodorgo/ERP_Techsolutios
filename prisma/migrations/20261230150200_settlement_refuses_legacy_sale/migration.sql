-- A repartição exige uma venda do ERP na rodada informada, mesmo fora do serviço.
BEGIN;

CREATE FUNCTION reject_legacy_sale_settlement() RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $fn$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auction_attempts
    WHERE tenant_id = NEW.tenant_id
      AND process_id = NEW.process_id
      AND round_number = NEW.sold_round
      AND outcome = 'SOLD'
      AND origin <> 'LEGACY_IMPORT'
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'settlement_legacy_sale';
END;
$fn$;

CREATE TRIGGER settlement_refuses_legacy_sale
BEFORE INSERT ON settlements
FOR EACH ROW EXECUTE FUNCTION reject_legacy_sale_settlement();

COMMIT;

-- ROLLBACK
-- BEGIN;
-- DROP TRIGGER settlement_refuses_legacy_sale ON settlements;
-- DROP FUNCTION reject_legacy_sale_settlement();
-- COMMIT;
