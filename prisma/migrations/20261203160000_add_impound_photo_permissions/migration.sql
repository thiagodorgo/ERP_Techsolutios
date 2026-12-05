-- B-LEG-M02-06b — chaves de tela para escrita e invalidação de fotos do dossiê.
-- Aditiva/idempotente: preserva permissões existentes e não remove atribuições.

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('screen:patios:processo:fotos', 'Consultar a tela Fotos do veículo no dossiê.'),
  ('screen:patios:processo:fotos:invalidar', 'Invalidar foto da custódia com motivo e trilha preservada.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'screen:patios:processo:fotos'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin', 'manager', 'operator', 'field_technician',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator', 'legacy_release_operator',
     'legacy_yard_supervisor', 'legacy_unit_manager', 'legacy_unit_authority_manager'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'screen:patios:processo:fotos:invalidar'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin', 'manager',
     'legacy_unit_manager', 'legacy_unit_authority_manager'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
