-- D-DONO-0101: perfis operacionais; nenhum poder novo de estorno, desconto ou conta.
-- Os perfis globais são compartilhados pelas organizações existentes.
BEGIN;
CREATE TEMP TABLE d01_caixaop_grants (
  role_key text NOT NULL, permission_key text NOT NULL,
  PRIMARY KEY (role_key, permission_key)
) ON COMMIT DROP;
INSERT INTO d01_caixaop_grants (role_key, permission_key) VALUES
  ('auditor', 'damages:read'),
  ('auditor', 'fines:read'),
  ('auditor', 'fuel_logs:read'),
  ('auditor', 'insurance_policies:read'),
  ('auditor', 'maintenance_orders:read'),
  ('auditor', 'professional_statements:read'),
  ('auditor', 'provider_vehicles:read'),
  ('auditor', 'purchase_orders:read'),
  ('auditor', 'purchase_quotes:read'),
  ('auditor', 'screen:fleet.damages'),
  ('auditor', 'screen:fleet.fines'),
  ('auditor', 'screen:fleet.fuel'),
  ('auditor', 'screen:fleet.insurance'),
  ('auditor', 'screen:fleet.maintenance'),
  ('auditor', 'screen:fleet.purchase-orders'),
  ('auditor', 'screen:fleet.purchase-quotes'),
  ('auditor', 'screen:fleet.statement'),
  ('auditor', 'screen:fleet.statementDetail'),
  ('auditor', 'screen:registry.guincheiros'),
  ('auditor', 'screen:registry.providerVehicles'),
  ('auditor', 'screen:registry.vehicles'),
  ('auditor', 'screen:telemetry.quilometragem'),
  ('auditor', 'screen:telemetry.rastreamento'),
  ('auditor', 'suppliers:read'),
  ('auditor', 'telemetry:read'),
  ('auditor', 'tow_drivers:read'),
  ('auditor', 'vehicles:read'),
  ('field_dispatcher', 'screen:registry.guincheiros'),
  ('field_dispatcher', 'screen:registry.vehicles'),
  ('field_dispatcher', 'screen:telemetry.rastreamento'),
  ('field_dispatcher', 'telemetry:read'),
  ('field_dispatcher', 'tow_drivers:read'),
  ('field_dispatcher', 'vehicles:read'),
  ('finance', 'charging:read'),
  ('finance', 'charging:settle'),
  ('finance', 'fines:create'),
  ('finance', 'fines:read'),
  ('finance', 'fines:update'),
  ('finance', 'fuel_logs:create'),
  ('finance', 'fuel_logs:read'),
  ('finance', 'fuel_logs:update'),
  ('finance', 'impound:read'),
  ('finance', 'insurance_policies:create'),
  ('finance', 'insurance_policies:read'),
  ('finance', 'insurance_policies:update'),
  ('finance', 'maintenance_orders:create'),
  ('finance', 'maintenance_orders:read'),
  ('finance', 'maintenance_orders:update'),
  ('finance', 'maintenance_orders:workshop'),
  ('finance', 'professional_statements:create'),
  ('finance', 'professional_statements:read'),
  ('finance', 'professional_statements:update'),
  ('finance', 'purchase_quotes:read'),
  ('finance', 'screen:financial_receipt_detail'),
  ('finance', 'screen:fleet.fines'),
  ('finance', 'screen:fleet.fuel'),
  ('finance', 'screen:fleet.insurance'),
  ('finance', 'screen:fleet.maintenance'),
  ('finance', 'screen:fleet.purchase-orders'),
  ('finance', 'screen:fleet.purchase-quotes'),
  ('finance', 'screen:fleet.statement'),
  ('finance', 'screen:fleet.statementDetail'),
  ('finance', 'screen:impound_charges'),
  ('finance', 'screen:impound_settlement'),
  ('finance', 'screen:patios.cash'),
  ('finance', 'screen:patios.processes'),
  ('inventory', 'maintenance_orders:create'),
  ('inventory', 'maintenance_orders:read'),
  ('inventory', 'maintenance_orders:update'),
  ('inventory', 'maintenance_orders:workshop'),
  ('inventory', 'purchase_quotes:create'),
  ('inventory', 'purchase_quotes:read'),
  ('inventory', 'purchase_quotes:share'),
  ('inventory', 'screen:fleet.maintenance'),
  ('inventory', 'screen:fleet.purchase-orders'),
  ('inventory', 'screen:fleet.purchase-quotes'),
  ('legacy_finance', 'charging:read'),
  ('legacy_finance', 'charging:settle'),
  ('legacy_finance', 'cheques:read'),
  ('legacy_finance', 'impound:read'),
  ('legacy_finance', 'reports:money:read'),
  ('legacy_finance', 'reports:read'),
  ('legacy_finance', 'screen:finance.cheques'),
  ('legacy_finance', 'screen:financial_receipt_detail'),
  ('legacy_finance', 'screen:impound_charges'),
  ('legacy_finance', 'screen:impound_settlement'),
  ('legacy_finance', 'screen:patios.cash'),
  ('legacy_finance', 'screen:patios.processes'),
  ('legacy_finance', 'screen:reports.financialTitles'),
  ('legacy_yard_operator', 'charging:read'),
  ('legacy_yard_operator', 'screen:impound_charges'),
  ('legacy_yard_operator', 'checklist_runs:acknowledge'),
  ('legacy_yard_operator', 'checklist_runs:complete'),
  ('legacy_yard_operator', 'checklist_runs:update'),
  ('legacy_yard_operator', 'impound:yard_checklist_create'),
  ('legacy_yard_operator', 'screen:registry.vehicles'),
  ('legacy_yard_operator', 'vehicles:read'),
  ('manager', 'damages:create'),
  ('manager', 'damages:read'),
  ('manager', 'damages:update'),
  ('manager', 'fuel_logs:create'),
  ('manager', 'fuel_logs:read'),
  ('manager', 'fuel_logs:update'),
  ('manager', 'maintenance_orders:create'),
  ('manager', 'maintenance_orders:read'),
  ('manager', 'maintenance_orders:update'),
  ('manager', 'maintenance_orders:workshop'),
  ('manager', 'provider_vehicles:create'),
  ('manager', 'provider_vehicles:read'),
  ('manager', 'provider_vehicles:update'),
  ('manager', 'purchase_quotes:create'),
  ('manager', 'purchase_quotes:read'),
  ('manager', 'purchase_quotes:share'),
  ('manager', 'screen:fleet.damages'),
  ('manager', 'screen:fleet.fuel'),
  ('manager', 'screen:fleet.maintenance'),
  ('manager', 'screen:fleet.purchase-orders'),
  ('manager', 'screen:fleet.purchase-quotes'),
  ('manager', 'screen:registry.guincheiros'),
  ('manager', 'screen:registry.providerVehicles'),
  ('manager', 'screen:registry.vehicles'),
  ('manager', 'screen:telemetry.quilometragem'),
  ('manager', 'screen:telemetry.rastreamento'),
  ('manager', 'telemetry:read'),
  ('manager', 'tow_drivers:create'),
  ('manager', 'tow_drivers:read'),
  ('manager', 'tow_drivers:update'),
  ('manager', 'vehicles:create'),
  ('manager', 'vehicles:read'),
  ('manager', 'vehicles:update'),
  ('operator', 'charging:read'),
  ('operator', 'charging:settle'),
  ('operator', 'checklist_runs:acknowledge'),
  ('operator', 'impound:read'),
  ('operator', 'impound:yard_checklist_create'),
  ('operator', 'provider_vehicles:read'),
  ('operator', 'screen:financial_receipt_detail'),
  ('operator', 'screen:impound_settlement'),
  ('operator', 'screen:patios.cash'),
  ('operator', 'screen:registry.guincheiros'),
  ('operator', 'screen:registry.providerVehicles'),
  ('operator', 'screen:registry.vehicles'),
  ('operator', 'screen:telemetry.rastreamento'),
  ('operator', 'telemetry:read'),
  ('operator', 'tow_drivers:read'),
  ('operator', 'vehicles:read'),
  ('tenant_admin', 'damages:approve_discount'),
  ('tenant_admin', 'damages:create'),
  ('tenant_admin', 'damages:read'),
  ('tenant_admin', 'damages:update'),
  ('tenant_admin', 'fines:create'),
  ('tenant_admin', 'fines:read'),
  ('tenant_admin', 'fines:update'),
  ('tenant_admin', 'fuel_logs:create'),
  ('tenant_admin', 'fuel_logs:read'),
  ('tenant_admin', 'fuel_logs:update'),
  ('tenant_admin', 'insurance_policies:create'),
  ('tenant_admin', 'insurance_policies:read'),
  ('tenant_admin', 'insurance_policies:update'),
  ('tenant_admin', 'maintenance_orders:create'),
  ('tenant_admin', 'maintenance_orders:read'),
  ('tenant_admin', 'maintenance_orders:update'),
  ('tenant_admin', 'maintenance_orders:workshop'),
  ('tenant_admin', 'professional_statements:create'),
  ('tenant_admin', 'professional_statements:read'),
  ('tenant_admin', 'professional_statements:update'),
  ('tenant_admin', 'provider_vehicles:create'),
  ('tenant_admin', 'provider_vehicles:read'),
  ('tenant_admin', 'provider_vehicles:update'),
  ('tenant_admin', 'purchase_orders:approve'),
  ('tenant_admin', 'purchase_orders:create'),
  ('tenant_admin', 'purchase_orders:read'),
  ('tenant_admin', 'purchase_orders:receive'),
  ('tenant_admin', 'purchase_orders:update'),
  ('tenant_admin', 'purchase_quotes:approve'),
  ('tenant_admin', 'purchase_quotes:create'),
  ('tenant_admin', 'purchase_quotes:read'),
  ('tenant_admin', 'purchase_quotes:share'),
  ('tenant_admin', 'screen:fleet.damages'),
  ('tenant_admin', 'screen:fleet.fines'),
  ('tenant_admin', 'screen:fleet.fuel'),
  ('tenant_admin', 'screen:fleet.insurance'),
  ('tenant_admin', 'screen:fleet.maintenance'),
  ('tenant_admin', 'screen:fleet.purchase-orders'),
  ('tenant_admin', 'screen:fleet.purchase-quotes'),
  ('tenant_admin', 'screen:fleet.statement'),
  ('tenant_admin', 'screen:fleet.statementDetail'),
  ('tenant_admin', 'screen:registry.guincheiros'),
  ('tenant_admin', 'screen:registry.providerVehicles'),
  ('tenant_admin', 'screen:registry.vehicles'),
  ('tenant_admin', 'screen:telemetry.quilometragem'),
  ('tenant_admin', 'screen:telemetry.rastreamento'),
  ('tenant_admin', 'suppliers:workshop'),
  ('tenant_admin', 'telemetry:read'),
  ('tenant_admin', 'tow_drivers:create'),
  ('tenant_admin', 'tow_drivers:read'),
  ('tenant_admin', 'tow_drivers:update'),
  ('tenant_admin', 'vehicles:create'),
  ('tenant_admin', 'vehicles:read'),
  ('tenant_admin', 'vehicles:update');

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

-- D-DONO-0101-FROTA-TABELA-APROVADA: retirar concessões antigas só dos perfis globais.
DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.tenant_id IS NULL AND r.key = 'manager'
  AND p.key IN ('fines:create', 'fines:read', 'fines:update', 'insurance_policies:create', 'insurance_policies:read', 'insurance_policies:update', 'professional_statements:read');

DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.tenant_id IS NULL AND r.key = 'field_dispatcher'
  AND p.key IN ('fines:read', 'fuel_logs:read', 'insurance_policies:read', 'maintenance_orders:read');

DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.tenant_id IS NULL AND r.key = 'operator'
  AND p.key IN ('damages:create', 'damages:read', 'fines:read', 'fuel_logs:create', 'fuel_logs:read', 'fuel_logs:update', 'insurance_policies:read', 'maintenance_orders:create', 'maintenance_orders:read', 'maintenance_orders:update', 'screen:fleet.purchase-orders');

DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.tenant_id IS NULL AND r.key = 'finance'
  AND p.key IN ('damages:read');

DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.tenant_id IS NULL AND r.key = 'legacy_yard_operator'
  AND p.key IN ('provider_vehicles:read', 'screen:registry.guincheiros', 'screen:registry.providerVehicles', 'tow_drivers:read');

DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.tenant_id IS NULL AND r.key = 'inventory'
  AND p.key IN ('yard:read', 'suppliers:read');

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
