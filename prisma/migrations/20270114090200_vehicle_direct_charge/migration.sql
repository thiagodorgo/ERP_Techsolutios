BEGIN;

CREATE TABLE vehicle_direct_charge_attempts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('test', 'live')),
  intent_id uuid NOT NULL,
  yard_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  operation text NOT NULL DEFAULT 'create' CHECK (operation = 'create'),
  binding_version integer NOT NULL,
  rate_id uuid NOT NULL,
  rate_version integer NOT NULL CHECK (rate_version > 0),
  rate_percent decimal(9,6) NOT NULL CHECK (rate_percent > 0 AND rate_percent <= 100),
  method text NOT NULL CHECK (method IN ('pix', 'boleto', 'credit', 'debit')),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  quote_id text NOT NULL CHECK (length(btrim(quote_id)) > 0),
  service_cents bigint NOT NULL CHECK (service_cents > 0),
  margin_cents bigint NOT NULL CHECK (margin_cents >= 0),
  fee_cents bigint NOT NULL CHECK (fee_cents >= 0),
  amount_cents bigint NOT NULL CHECK (amount_cents = service_cents + margin_cents + fee_cents),
  CONSTRAINT vehicle_direct_charge_attempts_guide_window_check CHECK (issued_at < expires_at),
  CONSTRAINT vehicle_direct_charge_attempts_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT vehicle_direct_charge_attempts_create_version_key UNIQUE (tenant_id, intent_id, version, operation),
  CONSTRAINT vehicle_direct_charge_attempts_intent_fkey FOREIGN KEY (tenant_id, intent_id)
    REFERENCES impound_payment_intents(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT vehicle_direct_charge_attempts_yard_fkey FOREIGN KEY (tenant_id, yard_id)
    REFERENCES yards(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT vehicle_direct_charge_attempts_binding_fkey FOREIGN KEY (tenant_id, environment, binding_version)
    REFERENCES vehicle_connect_binding_versions(tenant_id, environment, version) ON DELETE RESTRICT,
  CONSTRAINT vehicle_direct_charge_attempts_rate_fkey FOREIGN KEY (tenant_id, rate_id)
    REFERENCES platform_payout_share_rates(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE vehicle_direct_charge_outbox (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  attempt_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'ready' CHECK (state IN
    ('ready', 'dispatching', 'uncertain', 'sent', 'refused', 'divergent')),
  provider_intent_id text,
  refusal_code text,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, attempt_id),
  CONSTRAINT vehicle_direct_charge_outbox_attempt_fkey FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES vehicle_direct_charge_attempts(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT vehicle_direct_charge_outbox_result_check CHECK (
    (state = 'sent') = (provider_intent_id IS NOT NULL)
    AND (state = 'refused') = (refusal_code IS NOT NULL)
  ),
  UNIQUE (tenant_id, provider_intent_id)
);

CREATE INDEX vehicle_direct_charge_outbox_pending_idx ON vehicle_direct_charge_outbox (tenant_id, state, updated_at, attempt_id)
  WHERE state IN ('ready', 'dispatching', 'uncertain');

CREATE TRIGGER vehicle_direct_charge_attempts_history_trigger
BEFORE UPDATE OR DELETE ON vehicle_direct_charge_attempts
FOR EACH ROW EXECUTE FUNCTION vehicle_margin_ledger_entries_guard_history();

ALTER TABLE vehicle_direct_charge_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_direct_charge_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_direct_charge_attempts_tenant_isolation ON vehicle_direct_charge_attempts
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE vehicle_direct_charge_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_direct_charge_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_direct_charge_outbox_tenant_isolation ON vehicle_direct_charge_outbox
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- Volta: desfaz só o que esta migração criou — as duas tabelas (índice, gatilho, políticas e RLS
-- caem com elas). A função vehicle_margin_ledger_entries_guard_history é de 20270111020000 e fica.
-- ROLLBACK SQL
-- DROP TABLE IF EXISTS vehicle_direct_charge_outbox;
-- DROP TABLE IF EXISTS vehicle_direct_charge_attempts;
