BEGIN;

CREATE TABLE payout_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  credit_ref text NOT NULL,
  credited_amount numeric(12,2) NOT NULL,
  credited_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_settlement_part_unique UNIQUE (tenant_id, allocation_id),
  CONSTRAINT payout_settlement_credit_unique UNIQUE (tenant_id, credit_ref),
  CONSTRAINT payout_settlement_allocation_fk FOREIGN KEY (tenant_id, allocation_id)
    REFERENCES payout_allocations (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_settlement_receipt_fk FOREIGN KEY (tenant_id, receipt_id)
    REFERENCES payout_obligation_receipts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_settlement_credit_check CHECK (
    btrim(credit_ref) <> '' AND credited_amount > 0 AND credited_amount < 'NaN'::numeric AND isfinite(credited_at)
  )
);

ALTER TABLE payout_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_settlements FORCE ROW LEVEL SECURITY;
CREATE POLICY payout_settlements_tenant ON payout_settlements
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE FUNCTION payout_settlement_apply_part() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE payout_allocations a
  SET status = 'SETTLED'
  FROM payout_charges c, payout_obligation_receipts r
  WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.allocation_id
    AND a.status = 'SENT' AND a.amount = NEW.credited_amount
    AND c.tenant_id = a.tenant_id AND c.id = a.charge_id
    AND r.tenant_id = NEW.tenant_id AND r.id = NEW.receipt_id AND r.kind = 'PRIMARY'
    AND r.process_id = a.process_id AND r.yard_id = c.yard_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout_settlement_part_incoherent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION payout_settlement_preserve_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payout_settlement_history_immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER payout_settlement_apply_part AFTER INSERT ON payout_settlements
  FOR EACH ROW EXECUTE FUNCTION payout_settlement_apply_part();
CREATE TRIGGER payout_settlement_preserve_history BEFORE UPDATE OR DELETE ON payout_settlements
  FOR EACH ROW EXECUTE FUNCTION payout_settlement_preserve_history();

-- Preserve the original ledger rules. Only a sent allocation with a matching
-- settlement can take the newly supported transition.
CREATE OR REPLACE FUNCTION payout_preserve_ledger_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'payout_holds' THEN
      IF NEW."status" = 'DUE' AND NEW."remaining_amount" = NEW."amount" THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'payout_hold_initial_state_incoherent' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" IS DISTINCT FROM 'CALCULATED' THEN
      RAISE EXCEPTION 'payout_ledger_initial_state_incoherent' USING ERRCODE = '23514', DETAIL = TG_TABLE_NAME;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('payout_charges', 'payout_allocations') THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'updated_at', 'recipient_kind']) =
       (to_jsonb(OLD) - ARRAY['status', 'updated_at', 'recipient_kind']) THEN
      IF NEW."status" IS NOT DISTINCT FROM OLD."status"
         OR (OLD."status" = 'CALCULATED' AND NEW."status" = 'SENT') THEN
        RETURN NEW;
      END IF;
      IF TG_TABLE_NAME = 'payout_allocations' AND OLD."status" = 'SENT' AND NEW."status" = 'SETTLED'
         AND EXISTS (
           SELECT 1 FROM payout_settlements s
           WHERE s.tenant_id = OLD.tenant_id AND s.allocation_id = OLD.id
         ) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'payout_ledger_status_transition_invalid' USING ERRCODE = '23514', DETAIL = TG_TABLE_NAME;
    END IF;
  END IF;
  RAISE EXCEPTION 'payout_ledger_history_immutable' USING ERRCODE = '23514';
END;
$$;

COMMIT;
