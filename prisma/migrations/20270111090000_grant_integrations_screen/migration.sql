-- B-PROVEDORES-POR-PATIO (F5): chave propria da tela Integracoes. Aditiva e idempotente.
-- So os perfis que ja leem as conexoes mascaradas (provider_connections:read) recebem a tela; gravar segue exigindo
-- provider_connections:manage.
-- Volta atras, na mesma ordem:
--   DELETE FROM role_permissions rp USING permissions p WHERE p.id = rp.permission_id AND p.key = 'screen:tenant.integrations';
--   DELETE FROM permissions WHERE key = 'screen:tenant.integrations';

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:tenant.integrations', 'Tela Integracoes de pagamento e de nota.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin', 'auditor')
  AND p.key = 'screen:tenant.integrations'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
