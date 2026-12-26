-- Provisiona `screen:patios.authorityRemovals` (tela "Pedidos das autoridades", /patios/pedidos). Em produção o deploy
-- roda só `prisma migrate deploy` (sem `db:seed`): sem esta migração a permissão de tela nasceria morta no banco.
--
-- Aditiva e idempotente. Só permissão de TELA: ver e tratar os pedidos segue exigindo authority_removals:read/receive.
-- Distribuição: a mesma de toda tela `screen:*` (super_admin, platform_admin, tenant_admin e os perfis principais do legado).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key = 'screen:patios.authorityRemovals';
--   DELETE FROM permissions WHERE key = 'screen:patios.authorityRemovals';

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:patios.authorityRemovals', 'Tela Pedidos das autoridades (remoções pedidas pelos órgãos).')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'screen:patios.authorityRemovals'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
     'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
     'legacy_unit_authority_manager', 'legacy_finance'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
