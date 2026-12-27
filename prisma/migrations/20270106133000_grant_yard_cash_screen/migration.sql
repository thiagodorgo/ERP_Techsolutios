-- B-PAGINA-DO-CAIXA F2 — provisiona a chave da tela Caixa (menu Patios) no deploy.
-- Cria `screen:patios.cash` e a concede so a quem ja quita no balcao: administrador da organizacao, gestor, Liberacao,
-- Supervisor de patio e Gestor de unidade. A chave sozinha nao abre nada: as rotas exigem tambem as duas da quitacao.
-- So papel de SISTEMA (`tenant_id IS NULL`): o papel proprio de uma organizacao e dela.
-- Aditiva e idempotente. Volta atras manual (nunca automatica):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:patios.cash'
--      AND r.key IN ('tenant_admin', 'manager', 'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager');
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:patios.cash'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:patios.cash', 'Tela Patios - Caixa: situacao do caixa e movimento do dia.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('tenant_admin', 'manager', 'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager')
  AND p.key = 'screen:patios.cash'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
