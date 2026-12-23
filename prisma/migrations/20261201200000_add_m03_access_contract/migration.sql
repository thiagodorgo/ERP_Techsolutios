-- B-LEG-M03-01 — poderes e telas do contrato de cobrança/pagamento.
-- A autoridade de unidade mantém leitura/projeção/lançamento, mas perde a quitação herdada no M11-03.

BEGIN;

INSERT INTO permissions (key, description)
SELECT key, 'Permissão do contrato M03 de cobrança e pagamento.'
FROM unnest(ARRAY[
  'charging:project',
  'charging:reverse_settlement',
  'impound_payments:cancel',
  'impound_payments:read',
  'impound_payments:requery',
  'screen:billing_catalog',
  'screen:financial_receipt_detail',
  'screen:impound_charges',
  'screen:impound_online_payment',
  'screen:impound_settlement',
  'screen:owner_portal_payment'
]) AS key
ON CONFLICT (key) DO NOTHING;

WITH grants(role_key, permission_keys) AS (
  VALUES
    ('manager', 'charging:project charging:reverse_settlement impound_payments:cancel impound_payments:read impound_payments:requery screen:billing_catalog screen:financial_receipt_detail screen:impound_charges screen:impound_online_payment screen:impound_settlement'),
    ('finance', 'legacy_archive:read_financial screen:financial_receipt_detail'),
    ('legacy_release_operator', 'impound_payments:read screen:impound_charges screen:impound_online_payment screen:impound_settlement'),
    ('legacy_yard_supervisor', 'charging:project charging:reverse_settlement impound_payments:cancel impound_payments:read impound_payments:requery screen:impound_charges screen:impound_online_payment screen:impound_settlement'),
    ('legacy_unit_manager', 'charging:project charging:reverse_settlement impound_payments:cancel impound_payments:read impound_payments:requery screen:billing_catalog screen:financial_receipt_detail screen:impound_charges screen:impound_online_payment screen:impound_settlement'),
    ('legacy_unit_authority_manager', 'charging:project impound_payments:read impound_payments:requery screen:billing_catalog screen:financial_receipt_detail screen:impound_charges'),
    ('legacy_finance', 'legacy_archive:read_financial screen:financial_receipt_detail')
), expanded AS (
  SELECT role_key, regexp_split_to_table(permission_keys, ' ') AS permission_key
  FROM grants
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM expanded e
JOIN roles r ON r.key = e.role_key AND r.tenant_id IS NULL
JOIN permissions p ON p.key = e.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin')
  AND p.key = ANY(ARRAY[
    'charging:project',
    'charging:reverse_settlement',
    'impound_payments:cancel',
    'impound_payments:read',
    'impound_payments:requery',
    'screen:billing_catalog',
    'screen:financial_receipt_detail',
    'screen:impound_charges',
    'screen:impound_online_payment',
    'screen:impound_settlement',
    'screen:owner_portal_payment'
  ])
ON CONFLICT (role_id, permission_id) DO NOTHING;

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND r.key = 'legacy_unit_authority_manager'
  AND r.tenant_id IS NULL
  AND p.key = 'charging:settle';

COMMIT;
