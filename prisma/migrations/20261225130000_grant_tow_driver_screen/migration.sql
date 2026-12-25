-- B-CADASTROS-COMPLETOS (F9) — provisiona a chave da tela Cadastro de Guincheiros no deploy.
-- Mesmo padrão de 20261220130000_grant_provider_vehicles_screen. A chave de tela sozinha não abre
-- nada: menu, rota web e rotas do servidor continuam exigindo tow_drivers:read.
-- Concedida aos três administradores (mesma régua da tela-modelo de reboques) e aos perfis legacy_*
-- principais que o catálogo deriva; o complemento "transportadores autorizados" NÃO a recebe (não tem
-- tow_drivers).
-- A operacao e aditiva e idempotente; o backend continua sendo a autoridade de autorizacao.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:registry.guincheiros', 'Tela Cadastro de Guincheiros da frota de guinchos.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'super_admin', 'platform_admin', 'tenant_admin',
    'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
    'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
    'legacy_unit_authority_manager', 'legacy_finance'
  )
  AND p.key = 'screen:registry.guincheiros'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;

-- VOLTA (não executada pelo deploy; rodar à mão, nesta ordem, dentro de uma transação):
-- BEGIN;
-- DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = 'screen:registry.guincheiros');
-- DELETE FROM permissions WHERE key = 'screen:registry.guincheiros';
-- COMMIT;
