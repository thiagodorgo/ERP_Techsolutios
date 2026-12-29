-- CA-31: a tela não concede as ações de leitura ou alteração.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:patios.authorityUnitYards', 'Tela Unidades da autoridade (vínculos com pátios).')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'screen:patios.authorityUnitYards'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
     'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
     'legacy_unit_authority_manager', 'legacy_finance'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
