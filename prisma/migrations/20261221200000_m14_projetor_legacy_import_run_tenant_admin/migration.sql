BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('legacy_import:run', 'Executar a carga da migração do sistema antigo na própria organização, com auditoria do ator.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'legacy_import:run'
   AND r.key = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
