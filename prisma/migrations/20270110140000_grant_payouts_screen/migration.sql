-- B-LEG-M05-10 (F1) — provisiona a chave da tela Repasse no deploy.
-- Cria `screen:finance.payouts` e a concede a administrador da organização, gestor, financeiro e auditor: os quatro que já
-- têm `payouts:read`. A chave sozinha não abre dado: a rota exige `payouts:read`.
-- Só papel de SISTEMA (`tenant_id IS NULL`): o papel próprio de uma organização é dela.
-- Aditiva e idempotente. Volta atrás manual (nunca automática):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:finance.payouts'
--      AND r.key IN ('tenant_admin', 'manager', 'finance', 'auditor');
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:finance.payouts'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:finance.payouts', 'Tela Financeiro - Repasse dos patios.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('tenant_admin', 'manager', 'finance', 'auditor')
  AND p.key = 'screen:finance.payouts'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
