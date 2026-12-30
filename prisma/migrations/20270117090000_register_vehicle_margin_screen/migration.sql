-- Identidade da tela Margem de veículos. A tela é do núcleo e abre por padrão, com o recorte de pátio e os
-- valores ocultos sem reports:money:read; a chave existe para que a organização possa negá-la a uma pessoa.
-- Nasce sem concessão para nenhum papel. Aditiva e idempotente.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:reports.vehicleMargin', 'Tela de margem de veículos.')
ON CONFLICT (key) DO NOTHING;

COMMIT;

-- ROLLBACK (manual, nunca automático):
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:reports.vehicleMargin'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
