-- B-LEG-M11-06b — provisiona a tela Perfis de acesso no deploy.
-- A operacao e aditiva e idempotente; o backend continua sendo a autoridade de autorizacao.
-- So a permissao de TELA (classificacao), na mesma distribuicao das telas irmas de Usuarios: administradores e
-- perfis principais do patio. A leitura dos perfis segue exigindo a permissao de gerenciar perfis, como hoje.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:tenant.accessProfiles', 'Tela Perfis de acesso da organizacao.')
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
  AND p.key = 'screen:tenant.accessProfiles'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
