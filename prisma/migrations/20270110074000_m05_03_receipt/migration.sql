BEGIN;

CREATE TABLE payout_obligation_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  yard_id uuid NOT NULL,
  process_id uuid NOT NULL,
  obligation_key text NOT NULL,
  channel text NOT NULL,
  payment_ref text NOT NULL,
  kind text NOT NULL,
  payout text NOT NULL,
  expected_cents bigint NOT NULL,
  accumulated_cents bigint NOT NULL,
  currency text NOT NULL,
  confirmed_at text NOT NULL,
  evidence_ref text NOT NULL,
  recipient_credits jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_receipt_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT payout_receipt_idempotency_key UNIQUE (tenant_id, channel, payment_ref),
  CONSTRAINT payout_receipt_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT,
  CONSTRAINT payout_receipt_yard_fk FOREIGN KEY (tenant_id, yard_id) REFERENCES yards (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_receipt_process_fk FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_receipt_key_check CHECK (
    obligation_key <> '' AND obligation_key = btrim(obligation_key) AND obligation_key NOT LIKE 'stripe05b:%'
    AND btrim(payment_ref) <> '' AND btrim(evidence_ref) <> ''
  ),
  CONSTRAINT payout_receipt_payout_check CHECK (
    (kind = 'PRIMARY' AND channel = 'NEW' AND payout IN ('HELD', 'RELEASABLE'))
    OR (kind = 'PRIMARY' AND channel = 'LEGACY' AND payout = 'LEGACY_RECONCILIATION')
    OR (kind = 'DUPLICATE_HELD' AND channel IN ('NEW', 'LEGACY') AND payout = 'NO_NEW_PAYOUT')
  ),
  CONSTRAINT payout_receipt_evidence_check CHECK (
    expected_cents BETWEEN 1 AND 9007199254740991
    AND accumulated_cents BETWEEN expected_cents AND 9007199254740991
    AND currency ~ '^[A-Z]{3}$' AND confirmed_at ~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
    AND isfinite(confirmed_at::timestamptz) AND jsonb_typeof(recipient_credits) = 'array'
  )
);

CREATE UNIQUE INDEX payout_obligation_receipt_primary_partial
  ON payout_obligation_receipts (tenant_id, obligation_key) WHERE kind = 'PRIMARY';

CREATE TABLE duplicate_payment_refund_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT duplicate_payment_case_receipt_key UNIQUE (tenant_id, receipt_id),
  CONSTRAINT duplicate_payment_case_receipt_fk FOREIGN KEY (tenant_id, receipt_id)
    REFERENCES payout_obligation_receipts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT duplicate_payment_case_status_check CHECK (status IN ('OPEN', 'RECOVERY_REQUIRED'))
);

ALTER TABLE payout_obligation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_obligation_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY payout_obligation_receipts_tenant ON payout_obligation_receipts
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE duplicate_payment_refund_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE duplicate_payment_refund_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY duplicate_payment_refund_cases_tenant ON duplicate_payment_refund_cases
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE FUNCTION payout_receipt_validate_case() RETURNS trigger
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
        AND process_id = receipt.process_id AND yard_id = receipt.yard_id AND kind = 'PRIMARY'
    )
  THEN
    RAISE EXCEPTION 'payout_duplicate_requires_primary_and_case' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payout_receipt_requires_case AFTER INSERT ON payout_obligation_receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_receipt_validate_case();
CREATE CONSTRAINT TRIGGER payout_case_requires_duplicate AFTER INSERT ON duplicate_payment_refund_cases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payout_receipt_validate_case();

CREATE FUNCTION payout_receipt_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payout_receipt_history_immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER payout_receipt_history_immutable BEFORE UPDATE OR DELETE ON payout_obligation_receipts
  FOR EACH ROW EXECUTE FUNCTION payout_receipt_reject_change();
CREATE TRIGGER payout_case_history_immutable BEFORE UPDATE OR DELETE ON duplicate_payment_refund_cases
  FOR EACH ROW EXECUTE FUNCTION payout_receipt_reject_change();

COMMIT;
