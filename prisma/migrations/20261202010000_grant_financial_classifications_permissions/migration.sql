-- B-LEG-M12-08 — provisiona read/create/update de centros de custo e categorias financeiras no banco
-- (RBAC persistido). Sem migração de dados, as rotas respondem 403 para todos os papéis em produção
-- (deploy roda `prisma migrate deploy`, sem db:seed).
--
-- Segurança: aditiva e idempotente (ON CONFLICT nos dois passos).
-- Distribuição (FIN/GEST): read/create/update para manager (GEST) e finance (FIN). super_admin e
-- tenant_admin recebem por herança (catálogo integral / sem `platform:`); ainda assim entram no
-- grant explícito para paridade com o catálogo. platform_admin é pseudo-perfil (sem linha em roles).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key IN
--       ('cost_centers:read','cost_centers:create','cost_centers:update',
--        'financial_categories:read','financial_categories:create','financial_categories:update');
--   DELETE FROM permissions WHERE key IN
--     ('cost_centers:read','cost_centers:create','cost_centers:update',
--      'financial_categories:read','financial_categories:create','financial_categories:update');

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('cost_centers:read', 'Ler o cadastro de centros de custo (lista/detalhe).'),
  ('cost_centers:create', 'Criar centros de custo.'),
  ('cost_centers:update', 'Editar ou inativar centros de custo.'),
  ('financial_categories:read', 'Ler o cadastro de classificações financeiras (origens e históricos).'),
  ('financial_categories:create', 'Criar classificações financeiras da organização.'),
  ('financial_categories:update', 'Editar ou inativar classificações financeiras da organização.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key IN ('cost_centers:read', 'financial_categories:read')
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key IN (
   'cost_centers:create', 'cost_centers:update',
   'financial_categories:create', 'financial_categories:update'
 )
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
