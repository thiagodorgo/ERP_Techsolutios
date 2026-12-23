-- B-LEG-M14-05 — concede somente a execução do importador ao administrador da plataforma.
-- A permissão de organização não é ampliada; a migração é aditiva, idempotente e transacional.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('platform:legacy-import:run', 'Executar, pausar e retomar a migração do sistema antigo na plataforma.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'platform:legacy-import:run'
   AND r.key = 'super_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
