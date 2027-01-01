-- D-DONO-0101: perfis operacionais; nenhum poder novo de estorno, desconto ou conta.
-- Os perfis globais são compartilhados pelas organizações existentes.
BEGIN;
CREATE TEMP TABLE d01_caixaop_grants (
  role_key text NOT NULL, permission_key text NOT NULL,
  PRIMARY KEY (role_key, permission_key)
) ON COMMIT DROP;
INSERT INTO d01_caixaop_grants (role_key, permission_key) VALUES
  ('field_dispatcher', 'screen:registry.vehicles'),
  ('finance', 'charging:read'),
  ('finance', 'charging:settle'),
  ('finance', 'impound:read'),
  ('finance', 'purchase_quotes:read'),
  ('finance', 'screen:financial_receipt_detail'),
  ('finance', 'screen:fleet.purchase-orders'),
  ('finance', 'screen:fleet.purchase-quotes'),
  ('finance', 'screen:impound_settlement'),
  ('finance', 'screen:patios.cash'),
  ('finance', 'screen:patios.processes'),
  ('inventory', 'purchase_quotes:create'),
  ('inventory', 'purchase_quotes:read'),
  ('inventory', 'purchase_quotes:share'),
  ('inventory', 'screen:fleet.purchase-orders'),
  ('inventory', 'screen:fleet.purchase-quotes'),
  ('inventory', 'suppliers:read'),
  ('inventory', 'yard:read'),
  ('legacy_finance', 'charging:read'),
  ('legacy_finance', 'charging:settle'),
  ('legacy_finance', 'cheques:read'),
  ('legacy_finance', 'impound:read'),
  ('legacy_finance', 'reports:money:read'),
  ('legacy_finance', 'reports:read'),
  ('legacy_finance', 'screen:finance.cheques'),
  ('legacy_finance', 'screen:financial_receipt_detail'),
  ('legacy_finance', 'screen:impound_settlement'),
  ('legacy_finance', 'screen:patios.cash'),
  ('legacy_finance', 'screen:patios.processes'),
  ('legacy_finance', 'screen:reports.financialTitles'),
  ('manager', 'purchase_quotes:create'),
  ('manager', 'purchase_quotes:read'),
  ('manager', 'purchase_quotes:share'),
  ('manager', 'screen:fleet.purchase-orders'),
  ('manager', 'screen:fleet.purchase-quotes'),
  ('manager', 'screen:registry.vehicles'),
  ('operator', 'charging:read'),
  ('operator', 'charging:settle'),
  ('operator', 'impound:read'),
  ('operator', 'screen:financial_receipt_detail'),
  ('operator', 'screen:fleet.purchase-orders'),
  ('operator', 'screen:impound_settlement'),
  ('operator', 'screen:patios.cash'),
  ('operator', 'screen:registry.vehicles'),
  ('tenant_admin', 'purchase_quotes:approve'),
  ('tenant_admin', 'purchase_quotes:create'),
  ('tenant_admin', 'purchase_quotes:read'),
  ('tenant_admin', 'purchase_quotes:share'),
  ('tenant_admin', 'screen:fleet.purchase-quotes'),
  ('tenant_admin', 'screen:registry.vehicles');

INSERT INTO permissions (key, description)
VALUES ('screen:fleet.purchase-quotes', 'Abrir a tela de cotações de compra.')
ON CONFLICT (key) DO NOTHING;
INSERT INTO permissions (key, description)
SELECT DISTINCT permission_key, permission_key FROM d01_caixaop_grants
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM d01_caixaop_grants g
JOIN roles r ON r.key = g.role_key AND r.tenant_id IS NULL
JOIN permissions p ON p.key = g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Revogação expressa: o operador de pátio não abre nem recebe.
-- Não toca papéis particulares ou concessões de pessoas com funções cumulativas.
DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.tenant_id IS NULL AND r.key = 'legacy_yard_operator'
  AND p.key IN ('charging:settle', 'screen:impound_settlement', 'screen:patios.cash');

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM d01_caixaop_grants g
    JOIN roles r ON r.key = g.role_key AND r.tenant_id IS NULL
    JOIN permissions p ON p.key = g.permission_key
    LEFT JOIN role_permissions rp ON rp.role_id = r.id AND rp.permission_id = p.id
    WHERE rp.role_id IS NULL
  ) THEN RAISE EXCEPTION 'd01_caixaop_missing_profile_grant'; END IF;
  IF EXISTS (
    SELECT 1 FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE r.tenant_id IS NULL AND r.key = 'legacy_yard_operator'
      AND p.key IN ('charging:settle', 'screen:impound_settlement', 'screen:patios.cash')
  ) THEN RAISE EXCEPTION 'd01_caixaop_yard_operator_cash_forbidden'; END IF;
END $$;
COMMIT;
