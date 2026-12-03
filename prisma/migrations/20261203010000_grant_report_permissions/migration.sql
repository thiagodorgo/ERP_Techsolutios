-- B-LEG-M13-01 — provisiona no RBAC persistido as permissões da base de relatórios.
-- A aplicação protege valores com reports:money:read e arquivos com reports:export;
-- o deploy de produção executa migrações, sem depender do seed.
-- Migração aditiva e idempotente: conflitos preservam os registros existentes.

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('reports:money:read', 'Consultar relatórios que exibem valores financeiros.'),
  ('reports:export', 'Exportar relatórios em arquivo auditado.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'reports:money:read'
   AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin', 'manager', 'finance', 'auditor')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'reports:export'
   AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
