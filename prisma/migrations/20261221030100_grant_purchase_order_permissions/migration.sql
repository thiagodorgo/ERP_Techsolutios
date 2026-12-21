-- B-FROTA-COMPRAS fatia (c1): três chaves e exatamente seis pares papel-permissão.
BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('purchase_orders:update', 'Editar e movimentar o estado de pedidos de compra.'),
  ('purchase_orders:receive', 'Receber itens de pedidos de compra.'),
  ('purchase_orders:approve', 'Aprovar ou rejeitar pedidos de compra.'),
  ('screen:fleet.purchase-orders', 'Tela de pedidos de compra governada por liberação nominal.')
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
  AND p.key = 'screen:fleet.purchase-orders';

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND (r.key, p.key) IN (
    ('operator', 'purchase_orders:update'),
    ('manager', 'purchase_orders:update'),
    ('inventory', 'purchase_orders:receive'),
    ('manager', 'purchase_orders:receive'),
    ('finance', 'purchase_orders:approve'),
    ('tenant_admin', 'purchase_orders:approve')
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
