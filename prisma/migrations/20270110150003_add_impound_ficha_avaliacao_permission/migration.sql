-- B-LEG-M02-13 (13b) — provisiona a chave de tela da seção "Ficha de Avaliação" do dossiê (D-DONO-1412-RESPOSTAS).
-- A chave NÃO nasce bloqueada: super_admin/platform_admin herdam o catálogo integral e tenant_admin herda por
-- TENANT_ADMIN_PERMISSIONS (a chave não começa por "platform:" e não está no born-block). Aqui entram somente os
-- papéis operacionais/enumerados na EM-M0213-DONO: gestor, operador e os cinco perfis legados de pátio/gestão que já
-- carregam `impound:read`/`impound:inspect` via YARD_WORK.
-- Só papel de SISTEMA (`tenant_id IS NULL`): o papel próprio de uma organização é dela.
-- Aditiva e idempotente. -- ROLLBACK (manual, nunca automático):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:patios:processo:ficha-avaliacao'
--      AND r.key IN ('manager', 'operator', 'legacy_yard_operator', 'legacy_release_operator',
--                    'legacy_yard_supervisor', 'legacy_unit_manager', 'legacy_unit_authority_manager');
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:patios:processo:ficha-avaliacao'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

-- EM_M0213_TENANT_ADMIN_LIBERADO: os três administradores recebem a chave por herança do catálogo, sem linha aqui.
INSERT INTO permissions (key, description)
VALUES ('screen:patios:processo:ficha-avaliacao', 'Acessar a seção Ficha de Avaliação no dossiê do processo do pátio.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'manager',
    'operator',
    'legacy_yard_operator',
    'legacy_release_operator',
    'legacy_yard_supervisor',
    'legacy_unit_manager',
    'legacy_unit_authority_manager'
  )
  AND p.key = 'screen:patios:processo:ficha-avaliacao'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;