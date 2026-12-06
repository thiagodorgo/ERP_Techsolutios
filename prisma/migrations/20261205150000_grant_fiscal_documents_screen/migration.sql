-- B-LEG-M07-07p: provisiona a chave da tela Documentos Fiscais.
-- A concessao e aditiva e idempotente; platform_admin nao possui linha persistida.

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:finance.fiscalDocuments', 'Tela Documentos Fiscais do Financeiro.')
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
  AND p.key = 'screen:finance.fiscalDocuments'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
