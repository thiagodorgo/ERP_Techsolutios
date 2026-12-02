-- B-LEG-M12-08 — provisiona cost_centers:read/manage e financial_categories:read/manage no banco
-- (RBAC persistido). Sem migração de dados, as rotas respondem 403 para todos os papéis em produção
-- (deploy roda `prisma migrate deploy`, sem db:seed).
--
-- Segurança: aditiva e idempotente (ON CONFLICT nos dois passos).
-- Distribuição (FIN/GEST): read e manage para manager (GEST) e finance (FIN). super_admin e
-- tenant_admin recebem por herança (catálogo integral / sem `platform:`); ainda assim entram no
-- grant explícito para paridade com o catálogo. platform_admin é pseudo-perfil (sem linha em roles).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key IN
--       ('cost_centers:read','cost_centers:manage','financial_categories:read','financial_categories:manage');
--   DELETE FROM permissions WHERE key IN
--     ('cost_centers:read','cost_centers:manage','financial_categories:read','financial_categories:manage');

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('cost_centers:read', 'Ler o cadastro de centros de custo (lista/detalhe).'),
  ('cost_centers:manage', 'Criar e editar centros de custo (inativação lógica).'),
  ('financial_categories:read', 'Ler o cadastro de classificações financeiras (origens e históricos).'),
  ('financial_categories:manage', 'Criar e editar classificações financeiras da organização.')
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
 WHERE p.key IN ('cost_centers:manage', 'financial_categories:manage')
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;