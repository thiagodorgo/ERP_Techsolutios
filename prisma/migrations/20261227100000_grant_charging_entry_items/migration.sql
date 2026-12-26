-- B-J5-PERM-OPERADOR — chave própria dos itens de cobrança da entrada (decisoes-dono.md:2259, E9-Q1 = B; P1/P2/P3).
-- SEG-PERM: grant tenant_admin/super_admin/platform_admin decisoes-dono.md:2277-2281 (ninguém perde: já lançavam por charging:create); legacy_yard_operator e legacy_release_operator decisoes-dono.md:2259 (não são admin)
-- Aditiva e idempotente: só INSERT ... ON CONFLICT DO NOTHING; nada é apagado nem reescrito.
-- Rollback manual (nunca automático):
--   BEGIN; SET LOCAL row_security = off;
--   DELETE FROM user_permission_grants g USING permissions p WHERE g.permission_id = p.id AND p.key = 'charging:entry_items';
--   DELETE FROM role_permissions rp USING permissions p WHERE rp.permission_id = p.id AND p.key = 'charging:entry_items';
--   COMMIT;
BEGIN;

-- FAIL-CLOSED sob FORCE RLS de `roles` e `user_permission_grants`.
SET LOCAL row_security = off;

INSERT INTO permissions (key, description)
VALUES ('charging:entry_items', 'Lançar os itens de cobrança da entrada do veículo.')
ON CONFLICT (key) DO NOTHING;

-- (1) por papel: quem já lança encargo + o operador de pátio e a liberação (globais e cópias por organização)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'charging:entry_items'
   AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin', 'manager', 'legacy_yard_supervisor', 'legacy_unit_manager', 'legacy_unit_authority_manager', 'legacy_yard_operator', 'legacy_release_operator')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- (3) concessão individual ativa de charging:create (allow E deny) copiada: ninguém perde e o deny continua vencendo
INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
SELECT g.tenant_id, g.user_id, pn.id, g.effect, g.starts_at, g.expires_at,
       'B-J5-PERM-OPERADOR: cópia da concessão de charging:create', g.created_by, g.updated_by
  FROM user_permission_grants g
  JOIN permissions po ON po.id = g.permission_id AND po.key = 'charging:create'
 CROSS JOIN permissions pn
 WHERE pn.key = 'charging:entry_items'
   AND g.revoked_at IS NULL
ON CONFLICT (tenant_id, user_id, permission_id, effect) DO NOTHING;

COMMIT;
