-- B-LEG-M12-02 — provisiona `screen:registry.holidays` no banco (tela "Feriados" do catálogo de telas).
--
-- Problema que corrige: a tela de Feriados entrou no catálogo de navegação (navigation.registry.ts,
-- id `registry.holidays` → permissão `screen:registry.holidays`) sem migração de dados. Em produção o
-- deploy roda apenas `prisma migrate deploy` (sem `db:seed`), então a permissão nascia MORTA no banco e
-- a tela/rota protegida por ela responde 403 para todos os papéis, inclusive tenant_admin/super_admin.
--
-- Segurança: aditiva e idempotente (ON CONFLICT DO NOTHING nos dois passos).
-- Distribuição: a mesma de toda tela `screen:*` (padrão B-LEG-M11-03): super_admin, tenant_admin e os
-- perfis principais do legado. platform_admin é pseudo-perfil da sessão (não existe linha em `roles`).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key = 'screen:registry.holidays';
--   DELETE FROM permissions WHERE key = 'screen:registry.holidays';

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('screen:registry.holidays', 'Tela Feriados (calendário de feriados nacionais e municipais).')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'screen:registry.holidays'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
     'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
     'legacy_unit_authority_manager', 'legacy_finance'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
