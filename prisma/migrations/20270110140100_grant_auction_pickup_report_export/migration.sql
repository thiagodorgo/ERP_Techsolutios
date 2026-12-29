-- B-LEG-M06-06 · D-DONO-2712-LISTA-RETIRADOS-PERMISSAO
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('auction:pickup_report_export', 'Exportar a relação de retiradas do leilão.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin')
  AND p.key = 'auction:pickup_report_export'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
