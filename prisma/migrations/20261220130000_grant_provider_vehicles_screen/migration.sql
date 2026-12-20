-- B-LEG-M09-07 — provisiona a chave da tela Cadastro de Reboques no deploy.
-- Mesmo padrão de 20261218200000_grant_authority_credentials_screen. A chave de tela sozinha não abre
-- nada: menu, rota web e rotas do servidor continuam exigindo provider_vehicles:read.
-- A operacao e aditiva e idempotente; o backend continua sendo a autoridade de autorizacao.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:registry.providerVehicles', 'Tela Cadastro de Reboques da frota de guinchos.')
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
    'legacy_unit_authority_manager', 'legacy_finance',
    'legacy_complement_transport_authorizations'
  )
  AND p.key = 'screen:registry.providerVehicles'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
