-- D-DONO-0101: concessoes minimas dos operadores para a vistoria de chegada.
-- Somente papeis canonicos globais; nao altera papeis customizados, negacoes
-- individuais ou alcance. As guardas existentes continuam conferindo cada objeto.
BEGIN;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('legacy_yard_operator', 'impound:yard_checklist_create'),
  ('legacy_yard_operator', 'checklist_runs:acknowledge'),
  ('legacy_yard_operator', 'checklist_runs:update'),
  ('legacy_yard_operator', 'checklist_runs:complete'),
  ('operator', 'impound:yard_checklist_create'),
  ('operator', 'checklist_runs:acknowledge')
) AS grant_pair(role_key, permission_key)
JOIN roles r ON r.key = grant_pair.role_key AND r.tenant_id IS NULL
JOIN permissions p ON p.key = grant_pair.permission_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
