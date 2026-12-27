-- B-LEG-M09-02 (02b) — provisiona a chave da tela Orgaos e unidades (com as jurisdicoes) no deploy.
-- Cria `screen:registry.authorityUnits` e a concede exatamente aos perfis de organizacao que ja leem unidades de autoridade
-- (`authority_units:read`) ou jurisdicoes (`jurisdiction:read`). A chave sozinha nao abre dado nenhum: cada rota segue
-- exigindo a permissao dela. Os dois perfis de plataforma ficam de fora.
-- So papel de SISTEMA (`tenant_id IS NULL`): o papel proprio de uma organizacao e dela.
-- Aditiva e idempotente. Volta atras manual (nunca automatica):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:registry.authorityUnits'
--      AND r.key IN ('auditor', 'field_dispatcher', 'field_technician', 'legacy_consultation', 'legacy_management_consultation', 'legacy_release_operator', 'legacy_unit_authority_manager', 'legacy_unit_manager', 'legacy_yard_operator', 'legacy_yard_supervisor', 'manager', 'operator', 'technician', 'tenant_admin', 'viewer');
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:registry.authorityUnits'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:registry.authorityUnits', 'Tela Cadastros - Orgaos, unidades e jurisdicoes.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('auditor', 'field_dispatcher', 'field_technician', 'legacy_consultation', 'legacy_management_consultation', 'legacy_release_operator', 'legacy_unit_authority_manager', 'legacy_unit_manager', 'legacy_yard_operator', 'legacy_yard_supervisor', 'manager', 'operator', 'technician', 'tenant_admin', 'viewer')
  AND p.key = 'screen:registry.authorityUnits'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
