-- B-LEG-M07-03 (03a-2) + B-LEG-M07-05 (05a-2) — identidade das chaves de tela do CT-e e da ação de
-- lançar DF-e à mão. Tela do CT-e: concedida a tenant_admin, manager e finance por P-03-2
-- (decisoes-dono.md:1386), molde E3/02a-2. `fiscal_documents:manual_entry` nasce BLOQUEADA para todos
-- os papéis (D-DONO 12/12: toda permissão nova nasce bloqueada; P-2 do M07-05 segue aberta): só a
-- identidade entra aqui, sem grant de fábrica. Aditiva e idempotente. Só papéis de SISTEMA (tenant_id IS NULL).
BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('screen:patios:processo:cte', 'Acessar o modal do CT-e no processo do pátio.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO permissions (key, description) VALUES
  ('fiscal_documents:manual_entry', 'Lançar documento fiscal à mão no processo do pátio.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('tenant_admin', 'manager', 'finance')
  AND p.key = 'screen:patios:processo:cte'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;

-- ROLLBACK (manual, nunca automático):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:patios:processo:cte'
--      AND r.key IN ('tenant_admin', 'manager', 'finance');
--   DELETE FROM permissions p
--    WHERE p.key IN ('screen:patios:processo:cte', 'fiscal_documents:manual_entry')
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);