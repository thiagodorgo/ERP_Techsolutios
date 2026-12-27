BEGIN;
INSERT INTO permissions (key, description) VALUES
 ('provider_connections:read', 'Consultar conexões mascaradas da organização.'),
 ('provider_connections:manage', 'Cadastrar conexões e gravar credenciais da organização.')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE p.key IN ('provider_connections:read','provider_connections:manage')
AND (r.key IN ('tenant_admin','super_admin','platform_admin')
 OR (r.key = 'auditor' AND p.key = 'provider_connections:read'))
ON CONFLICT (role_id, permission_id) DO NOTHING;
COMMIT;
