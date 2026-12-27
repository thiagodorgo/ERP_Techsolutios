-- F19: provisiona a tela Configuracao fiscal no deploy. Aditiva e idempotente.
-- So a permissao de TELA, na mesma distribuicao das telas irmas; gravar e ler o cadastro segue exigindo fiscal_config:manage.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:tenant.fiscalConfiguration', 'Tela Configuracao fiscal da organizacao.')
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
  AND p.key = 'screen:tenant.fiscalConfiguration'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
