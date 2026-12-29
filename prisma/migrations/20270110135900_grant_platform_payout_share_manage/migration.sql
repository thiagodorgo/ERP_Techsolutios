BEGIN;

INSERT INTO permissions (key, description)
VALUES ('platform:payout-share:manage', 'Gerir a configuração comercial de repasse da plataforma.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r JOIN permissions p ON p.key = 'platform:payout-share:manage'
WHERE r.tenant_id IS NULL AND r.key = 'super_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
