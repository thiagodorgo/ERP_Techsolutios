BEGIN;
CREATE TABLE branch_receita_monthly_usage (
  month date PRIMARY KEY,
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  updated_at timestamptz(6) NOT NULL DEFAULT now()
);
CREATE TABLE branch_receita_lookups (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  performed_by uuid NOT NULL,
  cnpj varchar(14) NOT NULL CHECK (cnpj ~ '^[0-9]{14}$'),
  status text NOT NULL CHECK (status IN ('PENDING','FOUND','NOT_FOUND','FAILED')),
  billed boolean NOT NULL,
  failure_reason text,
  result jsonb,
  situation_status text,
  situation_status_date date,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,performed_by) REFERENCES users(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX branch_receita_cache ON branch_receita_lookups(tenant_id,cnpj,created_at DESC);
ALTER TABLE branch_receita_lookups ENABLE ROW LEVEL SECURITY;
ALTER TABLE branch_receita_lookups FORCE ROW LEVEL SECURITY;
CREATE POLICY branch_receita_tenant ON branch_receita_lookups
  USING (tenant_id = nullif(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id',true),'')::uuid);
COMMIT;
