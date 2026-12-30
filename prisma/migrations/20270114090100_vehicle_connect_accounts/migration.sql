BEGIN;

CREATE TABLE vehicle_connect_accounts (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('test', 'live')),
  account_id text NOT NULL CHECK (account_id ~ '^acct_[A-Za-z0-9]+$'),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, environment, account_id),
  CONSTRAINT vehicle_connect_accounts_owner_key UNIQUE (environment, account_id)
);

CREATE TABLE vehicle_connect_binding_versions (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('test', 'live')),
  version integer NOT NULL CHECK (version > 0),
  account_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('confirmed', 'revoked')),
  credential_version text NOT NULL CHECK (length(btrim(credential_version)) > 0),
  capable_methods text[] NOT NULL DEFAULT '{}',
  enabled_methods text[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT false,
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, environment, version),
  CONSTRAINT vehicle_connect_binding_versions_account_fkey
    FOREIGN KEY (tenant_id, environment, account_id)
    REFERENCES vehicle_connect_accounts(tenant_id, environment, account_id) ON DELETE RESTRICT,
  CONSTRAINT vehicle_connect_binding_versions_methods_check CHECK (
    capable_methods <@ ARRAY['pix', 'boleto', 'credit', 'debit']::text[]
    AND enabled_methods <@ capable_methods
    AND enabled = (cardinality(enabled_methods) > 0)
    AND (status = 'confirmed' OR (NOT enabled AND cardinality(capable_methods) = 0))
  )
);

CREATE TRIGGER vehicle_connect_accounts_history_trigger
BEFORE UPDATE OR DELETE ON vehicle_connect_accounts
FOR EACH ROW EXECUTE FUNCTION vehicle_margin_ledger_entries_guard_history();

CREATE TRIGGER vehicle_connect_binding_versions_history_trigger
BEFORE UPDATE OR DELETE ON vehicle_connect_binding_versions
FOR EACH ROW EXECUTE FUNCTION vehicle_margin_ledger_entries_guard_history();

ALTER TABLE vehicle_connect_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_connect_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_connect_accounts_tenant_isolation ON vehicle_connect_accounts
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE vehicle_connect_binding_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_connect_binding_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_connect_binding_versions_tenant_isolation ON vehicle_connect_binding_versions
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
