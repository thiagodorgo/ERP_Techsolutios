BEGIN;

INSERT INTO permissions (key, description)
SELECT key, 'Tela de Frota governada por liberação nominal.'
FROM unnest(ARRAY[
  'screen:registry.vehicles',
  'screen:fleet.fuel',
  'screen:fleet.maintenance',
  'screen:fleet.fines',
  'screen:fleet.insurance',
  'screen:fleet.damages',
  'screen:fleet.statement',
  'screen:fleet.statementDetail'
]) AS key
ON CONFLICT (key) DO NOTHING;

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND r.tenant_id IS NULL
  AND r.key = ANY(ARRAY[
    'super_admin', 'platform_admin', 'tenant_admin',
    'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
    'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
    'legacy_unit_authority_manager', 'legacy_finance'
  ])
  AND p.key = ANY(ARRAY[
    'screen:registry.vehicles',
    'screen:fleet.fuel',
    'screen:fleet.maintenance',
    'screen:fleet.fines',
    'screen:fleet.insurance',
    'screen:fleet.damages',
    'screen:fleet.statement',
    'screen:fleet.statementDetail'
  ]);

COMMIT;
