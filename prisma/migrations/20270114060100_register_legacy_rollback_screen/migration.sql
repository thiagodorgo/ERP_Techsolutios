-- A tela de acompanhamento preserva os papéis que já leem a virada.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:tenant.legacyRollback', 'Acompanhar a volta do lote corrente da organização.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT assigned.role_id, screen.id
FROM permissions action
JOIN role_permissions assigned ON assigned.permission_id = action.id
JOIN permissions screen ON screen.key = 'screen:tenant.legacyRollback'
WHERE action.key = 'legacy_import:read'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
