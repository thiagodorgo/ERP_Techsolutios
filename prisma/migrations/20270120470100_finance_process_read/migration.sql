-- Mandato 47 — D-DONO-0101-FINANCEIRO-CONSULTA-FICHA.
-- Apenas leitura da ficha e da cobrança; preserva concessões e negações individuais.
BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('impound:read', 'Consultar processos de custódia.'),
  ('charging:read', 'Consultar a cobrança do processo.'),
  ('screen:impound_charges', 'Consultar a guia de débitos do processo.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('finance', 'legacy_finance')
  AND p.key IN ('impound:read', 'charging:read', 'screen:impound_charges')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
