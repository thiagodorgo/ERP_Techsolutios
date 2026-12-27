-- B-LEG-M05-05 F3: decisão de repasse pelo Financeiro e Admin da organização (PP-R3-M0510-RECONCILE-ADMIN).
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('payouts:reconcile', 'Decidir pendências de perfil de repasse da organização.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r JOIN permissions p ON p.key = 'payouts:reconcile'
WHERE r.tenant_id IS NULL AND r.key IN ('finance', 'tenant_admin')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
