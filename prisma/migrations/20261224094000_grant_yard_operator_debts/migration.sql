-- B-OPERADOR-VE-DEBITOS-LIBERACAO — o Operador de pátio vê o que o veículo deve e conclui a liberação
-- (decisão do dono D-DONO-2212-RODADA-1, item 1, e D-DONO-2212-RODADA-8-ACESSOS, item 3: só veículos do pátio dele).
-- Concede a `legacy_yard_operator` a dupla que as leituras de cobrança exigem: `charging:read` e `screen:impound_charges`.
-- Nada mais: receber, lançar, simular, estornar, recibo, autorizar a saída e o Financeiro seguem fechados para ele.
-- Só papel de SISTEMA (`tenant_id IS NULL`), como a 20261223120000: o papel próprio de uma organização é dela.
-- Aditiva e idempotente. Volta atrás manual (nunca automática):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key IN ('charging:read', 'screen:impound_charges')
--      AND r.key = 'legacy_yard_operator';
BEGIN;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key = 'legacy_yard_operator'
  AND p.key IN ('charging:read', 'screen:impound_charges')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
