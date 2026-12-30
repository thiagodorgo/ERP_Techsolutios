BEGIN;

ALTER TABLE vehicle_margin_ledger_entries
  ADD COLUMN payment_receipt_id uuid,
  ADD CONSTRAINT vehicle_margin_ledger_receipt_fkey FOREIGN KEY (tenant_id, payment_receipt_id)
    REFERENCES impound_payment_receipts(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT vehicle_margin_ledger_receipt_ref_check CHECK (
    modality NOT IN ('direct_charge', 'direct_charge_reversal') OR
    (payment_receipt_id IS NOT NULL AND canonical_payment_ref = 'vehicle-receipt:' || payment_receipt_id::text)
  ) NOT VALID;

CREATE INDEX vehicle_margin_ledger_receipt_idx ON vehicle_margin_ledger_entries (tenant_id, payment_receipt_id)
  WHERE payment_receipt_id IS NOT NULL;

CREATE TABLE vehicle_connect_notice_inbox (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  environment text NOT NULL,
  account_id text NOT NULL,
  event_id text NOT NULL CHECK (length(btrim(event_id)) BETWEEN 1 AND 200),
  object_id text NOT NULL CHECK (length(btrim(object_id)) BETWEEN 1 AND 200),
  event_kind text NOT NULL CHECK (length(btrim(event_kind)) BETWEEN 1 AND 100),
  destination text NOT NULL CHECK (destination IN ('connected', 'platform')),
  received_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'processed', 'review')),
  PRIMARY KEY (tenant_id, environment, account_id, event_id),
  CONSTRAINT vehicle_connect_notice_inbox_account_fkey FOREIGN KEY (tenant_id, environment, account_id)
    REFERENCES vehicle_connect_accounts(tenant_id, environment, account_id) ON DELETE RESTRICT
);

CREATE INDEX vehicle_connect_notice_inbox_pending_idx ON vehicle_connect_notice_inbox
  (tenant_id, environment, account_id, received_at, event_id) WHERE state = 'pending';

CREATE TABLE vehicle_margin_fee_evidence (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  attempt_id uuid NOT NULL,
  provider_charge_id text NOT NULL CHECK (length(btrim(provider_charge_id)) BETWEEN 1 AND 200),
  provider_fee_id text NOT NULL CHECK (length(btrim(provider_fee_id)) BETWEEN 1 AND 200),
  balance_transaction_id text NOT NULL DEFAULT '',
  observed_cents bigint NOT NULL CHECK (observed_cents >= 0),
  refunded_cents bigint NOT NULL CHECK (refunded_cents >= 0 AND refunded_cents <= observed_cents),
  available boolean NOT NULL CHECK (NOT available OR length(btrim(balance_transaction_id)) > 0),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, attempt_id, provider_fee_id, refunded_cents, available, balance_transaction_id),
  CONSTRAINT vehicle_margin_fee_evidence_attempt_fkey FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES vehicle_direct_charge_attempts(tenant_id, id) ON DELETE RESTRICT
);

CREATE TRIGGER vehicle_margin_fee_evidence_history_trigger
BEFORE UPDATE OR DELETE ON vehicle_margin_fee_evidence
FOR EACH ROW EXECUTE FUNCTION vehicle_margin_ledger_entries_guard_history();

ALTER TABLE vehicle_connect_notice_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_connect_notice_inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_connect_notice_inbox_tenant_isolation ON vehicle_connect_notice_inbox
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE vehicle_margin_fee_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_margin_fee_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_margin_fee_evidence_tenant_isolation ON vehicle_margin_fee_evidence
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE TABLE vehicle_connect_notice_cursors (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  environment text NOT NULL,
  account_id text NOT NULL,
  cursor_ref text NOT NULL CHECK (length(btrim(cursor_ref)) BETWEEN 1 AND 300),
  PRIMARY KEY (tenant_id, environment, account_id),
  CONSTRAINT vehicle_connect_notice_cursor_account_fkey FOREIGN KEY (tenant_id, environment, account_id)
    REFERENCES vehicle_connect_accounts(tenant_id, environment, account_id) ON DELETE RESTRICT
);

ALTER TABLE vehicle_connect_notice_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_connect_notice_cursors FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_connect_notice_cursors_tenant_isolation ON vehicle_connect_notice_cursors
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- Volta: desfaz só o que esta migração criou — as três tabelas novas (índices, gatilho, políticas
-- e RLS caem com elas) e o acréscimo em vehicle_margin_ledger_entries (índice, CHECK, FK do recibo
-- on-line e coluna). Sem CASCADE: quem referencia estas tabelas as desfaz primeiro, pelo próprio rodapé.
-- ROLLBACK SQL
-- DROP TABLE IF EXISTS vehicle_connect_notice_cursors;
-- DROP TABLE IF EXISTS vehicle_margin_fee_evidence;
-- DROP TABLE IF EXISTS vehicle_connect_notice_inbox;
-- DROP INDEX IF EXISTS vehicle_margin_ledger_receipt_idx;
-- ALTER TABLE vehicle_margin_ledger_entries
--   DROP CONSTRAINT IF EXISTS vehicle_margin_ledger_receipt_ref_check,
--   DROP CONSTRAINT IF EXISTS vehicle_margin_ledger_receipt_fkey,
--   DROP COLUMN IF EXISTS payment_receipt_id;
