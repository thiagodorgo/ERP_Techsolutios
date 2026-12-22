-- B-FECHA-BALCAO-QUITACAO-TELA (fatia D) — quem quita no balcão lê o recibo que emitiu.
-- Concede `screen:financial_receipt_detail` a `legacy_release_operator` (Liberação) e `legacy_yard_supervisor`
-- (Supervisor de pátio): os dois já quitam e já leem os encargos. A chave sozinha não abre nada: as rotas do recibo
-- exigem também `impound:read` e o recorte de pátio. O Operador de pátio fica de fora por decisão do dono ("só o termo").
-- Só papel de SISTEMA (`tenant_id IS NULL`), como a 20261201200000: o papel próprio de uma organização é dela.
-- Aditiva e idempotente. Volta atrás manual (nunca automática):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND p.key = 'screen:financial_receipt_detail'
--      AND r.key IN ('legacy_release_operator', 'legacy_yard_supervisor');
BEGIN;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN ('legacy_release_operator', 'legacy_yard_supervisor')
  AND p.key = 'screen:financial_receipt_detail'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
