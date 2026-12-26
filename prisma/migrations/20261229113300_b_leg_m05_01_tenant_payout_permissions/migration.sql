-- B-LEG-M05-01: permissões tenant de repasse (Q14-A).
-- Perfis da plataforma não recebem concessão nesta etapa; há pergunta aberta.
BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('payouts:read', 'Consultar regras e recebedores de repasse.'),
  ('payouts:manage_rules', 'Gerir regras e recebedores de repasse.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r JOIN permissions p ON p.key = 'payouts:read'
WHERE r.tenant_id IS NULL AND r.key IN ('tenant_admin', 'finance', 'manager', 'auditor')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r JOIN permissions p ON p.key = 'payouts:manage_rules'
WHERE r.tenant_id IS NULL AND r.key IN ('tenant_admin', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
