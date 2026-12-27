-- B-LEG-M05-10: provisiona a secao Repasse do patio (ficha do patio). Aditiva e idempotente.
-- So a permissao de TELA, so para o administrador da organizacao e o financeiro (Q14); ler e gravar a regra
-- seguem exigindo payouts:read e payouts:manage_rules, que os dois ja tem.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:patios.yardPayoutRules', 'Secao Repasse do patio na ficha do patio.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('tenant_admin', 'finance')
  AND p.key = 'screen:patios.yardPayoutRules'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
