BEGIN;

CREATE OR REPLACE FUNCTION payout_receipt_validate_case() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  receipt payout_obligation_receipts%ROWTYPE;
  case_status text;
BEGIN
  IF TG_TABLE_NAME = 'payout_obligation_receipts' THEN
    receipt := NEW;
  ELSE
    SELECT * INTO STRICT receipt FROM payout_obligation_receipts
      WHERE tenant_id = NEW.tenant_id AND id = NEW.receipt_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM impound_processes
    WHERE tenant_id = receipt.tenant_id AND id = receipt.process_id AND yard_id = receipt.yard_id
  ) THEN
    RAISE EXCEPTION 'payout_receipt_process_yard' USING ERRCODE = '23514';
  END IF;

  SELECT status INTO case_status FROM duplicate_payment_refund_cases
    WHERE tenant_id = receipt.tenant_id AND receipt_id = receipt.id;
  IF receipt.kind = 'PRIMARY' THEN
    IF case_status IS NOT NULL THEN
      RAISE EXCEPTION 'payout_primary_has_case' USING ERRCODE = '23514';
    END IF;
  ELSIF case_status IS DISTINCT FROM
      (CASE WHEN jsonb_array_length(receipt.recipient_credits) = 0 THEN 'OPEN' ELSE 'RECOVERY_REQUIRED' END)
    OR NOT EXISTS (
      SELECT 1 FROM payout_obligation_receipts
      WHERE tenant_id = receipt.tenant_id AND obligation_key = receipt.obligation_key
        AND yard_id = receipt.yard_id AND kind = 'PRIMARY'
    )
  THEN
    RAISE EXCEPTION 'payout_duplicate_requires_primary_and_case' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

COMMIT;
