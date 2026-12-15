-- B-LEG-M10-03b — permissao de pre-entrada pelo app do guincho (D-DONO-LIBERACAO; ramo A da R4.3).
-- Chave NOVA que nasce BLOQUEADA para super_admin, platform_admin e tenant_admin (born-blocked).
-- Nenhum papel recebe a chave aqui: a distribuicao e por concessao nominal (user_permission_grants,
-- effect=allow), e so essa chave pode nascer sem expiracao (vale ate a revogacao pelo administrador).
-- Sem DDL e sem role_permissions (zero pares). A guarda dura fica no ramo da acao, nao no catalogo.
--
-- ROLLBACK (manual):
--   DELETE FROM permissions WHERE key = 'mobile:tow:intake';

BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('mobile:tow:intake', 'Registrar pré-entrada pelo app do guincho')
ON CONFLICT (key) DO NOTHING;

COMMIT;