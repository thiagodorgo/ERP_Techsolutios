-- B-LEG-M12-03 — provisiona `document_types:read` e `document_types:manage` no banco (RBAC persistido).
--
-- Problema que corrige: o gate persistente usa `role_permissions`; sem migração de dados, as rotas
-- /api/v1/document-types respondem 403 para todos os papéis em produção (deploy roda
-- `prisma migrate deploy`, sem `db:seed`).
--
-- Segurança: aditiva e idempotente (ON CONFLICT nos dois passos).
-- Distribuição deliberada (FIN/GEST = finance + manager): read e manage para finance e manager;
-- super_admin e tenant_admin recebem por herança (catálogo integral / sem `platform:`). platform_admin
-- é pseudo-perfil resolvido pela sessão (não existe linha em `roles`).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key IN ('document_types:read', 'document_types:manage');
--   DELETE FROM permissions WHERE key IN ('document_types:read', 'document_types:manage');

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('document_types:read', 'Ler o cadastro de formas de pagamento (lista/detalhe).'),
  ('document_types:manage', 'Criar e editar formas de pagamento, cada forma apontando para um dos 6 meios fixos.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'document_types:read'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'document_types:manage'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
