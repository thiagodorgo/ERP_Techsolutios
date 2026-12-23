-- B-LEG-M03-01 — reconcilia o catálogo runtime com o banco migrado sem seed.
-- O Financeiro já lê o catálogo de serviços; o gate M03 também exige a tela correspondente.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:billing_catalog', 'Acesso à tela do catálogo de serviços e tarifas.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.key = 'screen:billing_catalog'
WHERE r.key = 'finance'
  AND r.tenant_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
