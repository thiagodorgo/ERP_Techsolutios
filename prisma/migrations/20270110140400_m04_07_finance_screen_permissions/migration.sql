-- B-LEG-M04-07a: réplica aditiva das leituras já autorizadas nos papéis de sistema.
BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('screen:finance.accounts', 'Tela de contas financeiras.'),
  ('screen:finance.statement', 'Tela do extrato financeiro.'),
  ('screen:finance.reconciliation', 'Tela de conciliação financeira.'),
  ('screen:finance.archive', 'Tela do arquivo financeiro.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM (
  VALUES
    ('screen:finance.accounts', ARRAY['super_admin', 'platform_admin', 'tenant_admin', 'manager', 'viewer', 'finance', 'auditor', 'legacy_unit_manager', 'legacy_unit_authority_manager', 'legacy_finance']),
    ('screen:finance.statement', ARRAY['super_admin', 'platform_admin', 'tenant_admin', 'manager', 'viewer', 'finance', 'auditor', 'legacy_finance']),
    ('screen:finance.reconciliation', ARRAY['super_admin', 'platform_admin', 'tenant_admin', 'manager', 'viewer', 'finance', 'auditor', 'legacy_finance']),
    ('screen:finance.archive', ARRAY['super_admin', 'platform_admin', 'tenant_admin', 'manager', 'finance', 'auditor'])
) AS grant_group(permission_key, role_keys)
JOIN permissions p ON p.key = grant_group.permission_key
JOIN roles r ON r.key = ANY(grant_group.role_keys)
WHERE r.tenant_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
