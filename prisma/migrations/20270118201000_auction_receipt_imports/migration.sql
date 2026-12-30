-- AR em massa: entrada e espera duráveis, identificadas pela organização e pelo ato do cliente.
-- Rollback: exportar os recibos; DROP TABLE auction_receipt_imports;
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE auction_receipt_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL,
  client_action_id UUID NOT NULL, fingerprint TEXT NOT NULL, created_by UUID NOT NULL,
  data JSONB NOT NULL, created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT auction_receipt_imports_action_key UNIQUE (tenant_id,client_action_id),
  CONSTRAINT auction_receipt_imports_tenant_id_key UNIQUE (tenant_id,id),
  CONSTRAINT auction_receipt_imports_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT,
  CONSTRAINT auction_receipt_imports_actor_fkey FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT auction_receipt_imports_rows_chk CHECK (data ? 'rows' AND jsonb_typeof(data->'rows')='array' AND jsonb_array_length(data->'rows') BETWEEN 1 AND 200),
  CONSTRAINT auction_receipt_imports_fingerprint_chk CHECK (fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE INDEX auction_receipt_imports_actor_idx ON auction_receipt_imports(tenant_id,created_by,created_at);
ALTER TABLE auction_receipt_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE auction_receipt_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY auction_receipt_imports_tenant_isolation ON auction_receipt_imports
  USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
COMMIT;
