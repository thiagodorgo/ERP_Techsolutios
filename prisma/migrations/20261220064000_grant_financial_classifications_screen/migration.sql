-- B-LEG-M12-08b-b — provisiona a tela Classificações do financeiro no deploy.
-- A operação é aditiva e idempotente; o backend continua sendo a autoridade de autorização.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:registry.financialClassifications', 'Tela Classificações do financeiro.')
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
  AND p.key = 'screen:registry.financialClassifications'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
