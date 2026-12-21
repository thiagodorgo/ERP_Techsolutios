BEGIN;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'platform:legacy-import:run'
   AND r.key = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
