-- B-LEG-M05-07 07b — provisiona a chave da tela Edital de notificação no deploy.
-- Cria `screen:reports.noticeEdict` e a concede a administrador da organização e gestor: exatamente os dois perfis que já têm
-- `impound:notice_edict`. Nenhum perfil ganha ação nova: a chave sozinha não abre nada, a rota exige `impound:notice_edict`.
-- Só papel de SISTEMA (`tenant_id IS NULL`): o papel próprio de uma organização é dela.
-- Aditiva e idempotente. Volta atrás manual (nunca automática):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:reports.noticeEdict'
--      AND r.key IN ('tenant_admin', 'manager');
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:reports.noticeEdict'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:reports.noticeEdict', 'Tela Relatorios - Edital mensal de notificacao.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('tenant_admin', 'manager')
  AND p.key = 'screen:reports.noticeEdict'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
