-- B-LEG-M06-03 — separa condução, resultado, retirada e integração do leilão.
-- Migração aditiva: mantém impound:transition como segunda trava da máquina de estados.

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('auction:manage', 'Preparar e conduzir lotes e rodadas do leilão da organização.'),
  ('auction:record_result', 'Registrar ou importar o resultado do leilão da organização.'),
  ('auction:pickup', 'Autorizar e registrar a retirada física pelo arrematante na organização.'),
  ('auction:integration_manage', 'Configurar a integração autenticada com o parceiro de leilão da organização.')
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description;

-- Administradores recebem todo o eixo; a configuração da integração não desce ao gestor.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin')
  AND p.key IN ('auction:manage', 'auction:record_result', 'auction:pickup', 'auction:integration_manage')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key = 'manager'
  AND p.key IN ('auction:manage', 'auction:record_result', 'auction:pickup')
ON CONFLICT (role_id, permission_id) DO NOTHING;

WITH legacy_grants(role_key, permission_key) AS (
  VALUES
    ('legacy_yard_operator', 'auction:manage'),
    ('legacy_yard_operator', 'auction:record_result'),
    ('legacy_release_operator', 'auction:manage'),
    ('legacy_release_operator', 'auction:record_result'),
    ('legacy_release_operator', 'auction:pickup'),
    ('legacy_yard_supervisor', 'auction:manage'),
    ('legacy_yard_supervisor', 'auction:record_result'),
    ('legacy_yard_supervisor', 'auction:pickup'),
    ('legacy_yard_supervisor', 'auction:appraise'),
    ('legacy_yard_supervisor', 'auction:reclaim'),
    ('legacy_unit_manager', 'auction:manage'),
    ('legacy_unit_manager', 'auction:record_result'),
    ('legacy_unit_manager', 'auction:pickup'),
    ('legacy_unit_manager', 'auction:appraise'),
    ('legacy_unit_manager', 'auction:reclaim'),
    ('legacy_unit_authority_manager', 'auction:manage'),
    ('legacy_unit_authority_manager', 'auction:record_result'),
    ('legacy_unit_authority_manager', 'auction:pickup'),
    ('legacy_unit_authority_manager', 'auction:appraise'),
    ('legacy_unit_authority_manager', 'auction:reclaim')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM legacy_grants g
JOIN roles r ON r.key = g.role_key AND r.tenant_id IS NULL
JOIN permissions p ON p.key = g.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
