BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('screen:reports.financialTitles', 'Tela de contas a receber e a pagar.'),
  ('screen:reports.monthlyAuthority', 'Tela de prestação mensal da autoridade.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('auditor', 'finance', 'manager', 'platform_admin', 'super_admin', 'tenant_admin')
  AND p.key IN ('screen:reports.financialTitles', 'screen:reports.monthlyAuthority')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
