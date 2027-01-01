-- Mandato 47 — D-DONO-0101-FINANCEIRO-CONSULTA-FICHA.
-- Apenas leitura da ficha e da cobrança; preserva concessões e negações individuais.
-- `charging:read` é chave antiga: nasce do provisionamento, não daqui. Onde ela já existe, a concessão abaixo vale;
-- em banco só migrado, o provisionamento cria a chave e concede.
BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('impound:read', 'Consultar processos de custódia.'),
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
