-- B-LEG-M06-07 — permissão própria do retorno do leilão (lançar o valor e conferir o lançamento de outra pessoa).
-- Vai aos papéis de sistema que já registram resultado (auction:record_result), menos o Operador de pátio: ele vê o débito
-- do veículo e nenhum outro dinheiro.
-- Só papel de SISTEMA (`tenant_id IS NULL`): o papel próprio de uma organização é dela.
-- Aditiva e idempotente. ROLLBACK (manual, nunca automático):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL AND p.key = 'auction:record_return';
--   DELETE FROM permissions p WHERE p.key = 'auction:record_return'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('auction:record_return', 'Retorno do leilão: lançar o valor da venda e conferir o lançamento feito por outra pessoa.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'super_admin',
    'platform_admin',
    'tenant_admin',
    'manager',
    'legacy_release_operator',
    'legacy_yard_supervisor',
    'legacy_unit_manager',
    'legacy_unit_authority_manager'
  )
  AND p.key = 'auction:record_return'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
