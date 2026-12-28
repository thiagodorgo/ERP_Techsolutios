BEGIN;

INSERT INTO permissions (key, description)
VALUES ('work_orders:claim', 'Tomar um chamado de remoção como motorista vinculado.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key = 'field_technician'
  AND p.key = 'work_orders:claim'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
