-- B-LEG-M02-06b — capacidades estreitas de envio por etapa do dossiê fotográfico.
-- Aditiva/idempotente: não amplia leitura, vistoria geral nem invalidação.

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('impound:photos_upload_documents', 'Enviar fotos da etapa Documentos no dossiê da custódia.'),
  ('impound:photos_upload_repairs', 'Enviar fotos da etapa Reparos no dossiê da custódia.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'impound:photos_upload_documents'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin', 'manager', 'field_technician',
     'legacy_unit_manager', 'legacy_unit_authority_manager'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'impound:photos_upload_repairs'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin', 'manager', 'operator',
     'legacy_yard_operator', 'legacy_release_operator', 'legacy_yard_supervisor',
     'legacy_unit_manager', 'legacy_unit_authority_manager'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
