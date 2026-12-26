BEGIN;
INSERT INTO permissions (key, description)
VALUES ('charging:cash_out', 'Registrar e estornar saída de caixa.'),
       ('charging:cash_out_approve', 'Autorizar saídas de caixa.')
ON CONFLICT (key) DO NOTHING;
WITH grants(role_key, permission_key) AS (VALUES
  ('tenant_admin', 'charging:cash_out'), ('tenant_admin', 'charging:cash_out_approve'),
  ('manager', 'charging:cash_out'), ('manager', 'charging:cash_out_approve'),
  ('legacy_release_operator', 'charging:cash_out'),
  ('legacy_yard_supervisor', 'charging:cash_out'), ('legacy_yard_supervisor', 'charging:cash_out_approve'),
  ('legacy_unit_manager', 'charging:cash_out'), ('legacy_unit_manager', 'charging:cash_out_approve')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM grants g
JOIN roles r ON r.key = g.role_key AND r.tenant_id IS NULL
JOIN permissions p ON p.key = g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;
-- Volta operacional, após retirar usos: excluir apenas estas concessões e as duas chaves se não houver referências.
COMMIT;
