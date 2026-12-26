-- Triagem do pedido da autoridade — as duas chaves novas: ver a fila e aceitar o pedido.
-- Quem atende e o pátio recebem; dos administradores, só o da organização. super_admin e platform_admin ficam fora.
-- Aditiva e idempotente; o backend continua sendo a autoridade de autorização.

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('authority_removals:read', 'Ver os pedidos de remoção enviados pelos órgãos.'),
  ('authority_removals:receive', 'Completar, juntar e aceitar os pedidos de remoção enviados pelos órgãos.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'tenant_admin', 'manager', 'field_dispatcher', 'viewer', 'operator', 'auditor',
    'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator', 'legacy_release_operator',
    'legacy_yard_supervisor', 'legacy_unit_manager', 'legacy_unit_authority_manager'
  )
  AND p.key = 'authority_removals:read'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'tenant_admin', 'manager', 'field_dispatcher', 'operator',
    'legacy_yard_operator', 'legacy_yard_supervisor', 'legacy_unit_manager', 'legacy_unit_authority_manager'
  )
  AND p.key = 'authority_removals:receive'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;

-- VOLTA (não executada pelo deploy; rodar à mão, nesta ordem, dentro de uma transação):
-- BEGIN;
-- DELETE FROM user_permission_grants WHERE permission_id IN (SELECT id FROM permissions WHERE key IN ('authority_removals:read', 'authority_removals:receive'));
-- DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key IN ('authority_removals:read', 'authority_removals:receive'));
-- DELETE FROM permissions WHERE key IN ('authority_removals:read', 'authority_removals:receive');
-- COMMIT;
