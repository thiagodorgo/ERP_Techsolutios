BEGIN;

INSERT INTO permissions (key, description)
VALUES ('impound:notice_edict', 'Consultar edital mensal de notificacoes.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.key IN ('tenant_admin', 'manager') AND p.key = 'impound:notice_edict'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
