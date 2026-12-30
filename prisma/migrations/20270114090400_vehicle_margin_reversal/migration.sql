BEGIN;

CREATE TABLE vehicle_margin_dispute_events (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  origin_entry_id uuid NOT NULL,
  provider_dispute_id text NOT NULL CHECK (length(btrim(provider_dispute_id)) BETWEEN 1 AND 190),
  phase text NOT NULL CHECK (phase IN ('open', 'won', 'lost')),
  reserved_margin_cents bigint NOT NULL CHECK (reserved_margin_cents >= 0),
  company_fee_cents bigint NOT NULL CHECK (company_fee_cents >= 0),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, origin_entry_id, provider_dispute_id, phase),
  CONSTRAINT vehicle_margin_dispute_origin_fkey FOREIGN KEY (tenant_id, origin_entry_id)
    REFERENCES vehicle_margin_ledger_entries(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT vehicle_margin_dispute_amounts_check
    CHECK ((phase = 'open' OR reserved_margin_cents = 0) AND (phase = 'lost' OR company_fee_cents = 0))
);

CREATE UNIQUE INDEX vehicle_margin_dispute_terminal_key ON vehicle_margin_dispute_events
  (tenant_id, origin_entry_id, provider_dispute_id) WHERE phase IN ('won', 'lost');

CREATE TRIGGER vehicle_margin_dispute_events_history_trigger
BEFORE UPDATE OR DELETE ON vehicle_margin_dispute_events
FOR EACH ROW EXECUTE FUNCTION vehicle_margin_ledger_entries_guard_history();

ALTER TABLE vehicle_margin_dispute_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_margin_dispute_events FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_margin_dispute_events_tenant_isolation ON vehicle_margin_dispute_events
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE TABLE vehicle_margin_return_requests (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  receipt_id uuid NOT NULL,
  economic_id text NOT NULL CHECK (length(btrim(economic_id)) BETWEEN 1 AND 190),
  channel text NOT NULL CHECK (channel IN ('provider_refund', 'separate_fee')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 200),
  requested_at timestamptz NOT NULL,
  dispatch_state text NOT NULL DEFAULT 'ready' CHECK (dispatch_state IN ('ready', 'dispatching', 'uncertain', 'sent')),
  provider_return_id text,
  CONSTRAINT vehicle_margin_return_dispatch_check CHECK ((dispatch_state = 'sent') = (provider_return_id IS NOT NULL)),
  PRIMARY KEY (tenant_id, receipt_id, economic_id),
  CONSTRAINT vehicle_margin_return_receipt_fkey FOREIGN KEY (tenant_id, receipt_id)
    REFERENCES impound_payment_receipts(tenant_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER vehicle_margin_return_requests_history_trigger
BEFORE UPDATE OF tenant_id, receipt_id, economic_id, channel, amount_cents, evidence, requested_at OR DELETE
ON vehicle_margin_return_requests
FOR EACH ROW EXECUTE FUNCTION vehicle_margin_ledger_entries_guard_history();

ALTER TABLE vehicle_margin_return_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_margin_return_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_margin_return_requests_tenant_isolation ON vehicle_margin_return_requests
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE FUNCTION vehicle_margin_guard_direct_reversal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  original vehicle_margin_ledger_entries%ROWTYPE;
  returned_service bigint;
  returned_margin bigint;
BEGIN
  SELECT * INTO original
    FROM vehicle_margin_ledger_entries
    WHERE tenant_id = NEW.tenant_id AND id = NEW.adjustment_of_entry_id
    FOR UPDATE;
  IF NOT FOUND OR original.adjustment_of_entry_id IS NOT NULL OR
     NEW.canonical_payment_ref <> original.canonical_payment_ref OR NEW.installment <> original.installment OR
     NEW.yard_id <> original.yard_id OR NEW.rate_id <> original.rate_id OR
     NEW.rate_version <> original.rate_version OR NEW.rate_percent <> original.rate_percent OR
     NEW.base_cents > 0 OR NEW.margin_cents > 0 OR NEW.fee_cents <> 0 OR
     NEW.gross_cents <> NEW.base_cents + NEW.margin_cents THEN
    RAISE EXCEPTION 'vehicle_margin_reversal_invalid' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(sum(-base_cents), 0), COALESCE(sum(-margin_cents), 0)
    INTO returned_service, returned_margin
    FROM vehicle_margin_ledger_entries
    WHERE tenant_id = NEW.tenant_id AND adjustment_of_entry_id = original.id;
  IF returned_service - NEW.base_cents > original.base_cents OR returned_margin - NEW.margin_cents > original.margin_cents THEN
    RAISE EXCEPTION 'vehicle_margin_reversal_limit' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER vehicle_margin_direct_reversal_limit
BEFORE INSERT ON vehicle_margin_ledger_entries
FOR EACH ROW WHEN (NEW.modality = 'direct_charge_reversal')
EXECUTE FUNCTION vehicle_margin_guard_direct_reversal();

COMMIT;

-- Volta: desfaz só o que esta migração criou — o gatilho e a função do limite de reversa sobre
-- vehicle_margin_ledger_entries e as duas tabelas (índices, gatilhos, políticas e RLS caem com elas).
-- As restrições e o gatilho da 20270114090500 vivem nas tabelas e caem com elas; a função dela fica.
-- ROLLBACK SQL
-- DROP TRIGGER IF EXISTS vehicle_margin_direct_reversal_limit ON vehicle_margin_ledger_entries;
-- DROP TABLE IF EXISTS vehicle_margin_return_requests;
-- DROP TABLE IF EXISTS vehicle_margin_dispute_events;
-- DROP FUNCTION IF EXISTS vehicle_margin_guard_direct_reversal();
