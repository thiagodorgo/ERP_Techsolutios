-- B-SEG-PERM-NOVA-BLOQUEADA
-- SEG-PERM: admin revogado decisoes-dono.md:1206; motivo: só o admin da organização mantém financial_entries:reverse.
-- ROLLBACK OPERACIONAL: antes do deploy, capture privadamente os pares (role_id, permission_id)
-- que este DELETE atingirá. Uma reversão sob nova decisão reinsere somente esses pares capturados;
-- não se concede a papel que nunca teve a permissão.
BEGIN;
SET LOCAL row_security = off;

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND p.key = 'financial_entries:reverse'
  AND r.key IN ('super_admin','platform_admin');

COMMIT;
