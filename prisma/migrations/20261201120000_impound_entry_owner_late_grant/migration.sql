BEGIN;

ALTER TABLE impound_processes
  ADD COLUMN driver_name TEXT,
  ADD COLUMN owner_name TEXT,
  ADD COLUMN owner_postal_code TEXT,
  ADD COLUMN owner_street TEXT,
  ADD COLUMN owner_number TEXT,
  ADD COLUMN owner_complement TEXT,
  ADD COLUMN owner_neighborhood TEXT,
  ADD COLUMN owner_city TEXT,
  ADD COLUMN owner_state TEXT,
  ADD COLUMN owner_ibge TEXT;

CREATE TABLE impound_late_entry_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  requester_user_id UUID NOT NULL,
  approver_user_id UUID NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'impound_entry'),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  valid_on DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT impound_late_entry_grants_requester_fk FOREIGN KEY (tenant_id, requester_user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT impound_late_entry_grants_approver_fk FOREIGN KEY (tenant_id, approver_user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT impound_late_entry_grants_sod_chk CHECK (requester_user_id <> approver_user_id),
  CONSTRAINT impound_late_entry_grants_daily_uq UNIQUE (tenant_id, requester_user_id, scope, valid_on)
);

CREATE INDEX impound_late_entry_grants_tenant_day_idx ON impound_late_entry_grants (tenant_id, valid_on);

ALTER TABLE impound_late_entry_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE impound_late_entry_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY impound_late_entry_grants_tenant_isolation ON impound_late_entry_grants
  USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

INSERT INTO permissions (key, description)
VALUES
  ('impound:correct_entry_date', 'Corrigir a data de entrada de processo confirmado, com motivo e trilha.'),
  ('late_entry:grant', 'Conceder autorização diária de lançamento fora do prazo a outro usuário.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key IN ('impound:correct_entry_date', 'late_entry:grant')
   AND r.key IN ('super_admin', 'tenant_admin', 'manager')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
