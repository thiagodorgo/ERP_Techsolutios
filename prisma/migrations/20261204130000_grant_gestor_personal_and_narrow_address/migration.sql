BEGIN;

INSERT INTO permissions (key, description)
VALUES ('parties:update_address', 'Corrigir o endereço de uma pessoa')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN (VALUES
  ('super_admin', 'parties:update_address'),
  ('platform_admin', 'parties:update_address'),
  ('tenant_admin', 'parties:update_address'),
  ('legacy_yard_supervisor', 'parties:update_address'),
  ('legacy_unit_manager', 'parties:update_address'),
  ('legacy_unit_authority_manager', 'parties:update_address'),
  ('legacy_complement_notify_presentations', 'parties:update_address'),
  ('manager', 'parties:read'),
  ('manager', 'parties:read_personal'),
  ('manager', 'screen:registry.parties')
) AS grants(role_key, permission_key) ON grants.role_key = r.key
JOIN permissions p ON p.key = grants.permission_key
WHERE r.tenant_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND r.key = 'legacy_complement_notify_presentations'
  AND r.tenant_id IS NULL
  AND p.key = 'parties:update';

COMMIT;

-- Volta autorizada:
-- INSERT INTO role_permissions (role_id, permission_id)
-- SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
-- WHERE r.key = 'legacy_complement_notify_presentations' AND r.tenant_id IS NULL AND p.key = 'parties:update'
-- ON CONFLICT (role_id, permission_id) DO NOTHING;
-- DELETE FROM role_permissions rp USING roles r, permissions p
-- WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--   AND (r.key, p.key) IN (('super_admin','parties:update_address'),('platform_admin','parties:update_address'),('tenant_admin','parties:update_address'),('legacy_yard_supervisor','parties:update_address'),('legacy_unit_manager','parties:update_address'),('legacy_unit_authority_manager','parties:update_address'),('legacy_complement_notify_presentations','parties:update_address'),('manager','parties:read'),('manager','parties:read_personal'),('manager','screen:registry.parties'));
