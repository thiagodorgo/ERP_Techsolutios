-- B-LEG-M13-03 F2 — provisiona a chave da tela Estoque em custódia no deploy.
-- Cria `screen:reports.stock` e a concede a administrador da organização, gestor, financeiro e auditor: exatamente os
-- quatro da resposta do dono. A chave sozinha não abre nada: a rota exige `reports:read` e `reports:money:read`.
-- Só papel de SISTEMA (`tenant_id IS NULL`): o papel próprio de uma organização é dela.
-- Aditiva e idempotente. Volta atrás manual (nunca automática):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:reports.stock'
--      AND r.key IN ('tenant_admin', 'manager', 'finance', 'auditor');
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:reports.stock'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:reports.stock', 'Tela Relatorios - Estoque em custodia com dias e saldo devedor.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('tenant_admin', 'manager', 'finance', 'auditor')
  AND p.key = 'screen:reports.stock'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
