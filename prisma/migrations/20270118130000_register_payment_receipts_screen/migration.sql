-- Identidade da tela Recebimentos e distribuição. Quem abre a tela é quem já tem reports:read e
-- reports:money:read; a chave existe para que a organização possa negá-la a uma pessoa.
-- Nasce sem concessão para nenhum papel. Aditiva e idempotente.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:reports.paymentReceipts', 'Tela de recebimentos e distribuição.')
ON CONFLICT (key) DO NOTHING;

COMMIT;

-- ROLLBACK (manual, nunca automático):
--   DELETE FROM permissions p
--    WHERE p.key = 'screen:reports.paymentReceipts'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
