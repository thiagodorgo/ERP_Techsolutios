-- B-LEG-M10-05p — identidade `legacy_import:write` + grant de fábrica APENAS para `tenant_admin`.
-- Decisão do dono (decisoes-dono.md:1607-1610): a chave pertence a tenant_admin E platform_admin; nenhum
-- outro papel recebe. Platform_admin é pseudo-papel (sem linha global persistida em `roles`), então o grant
-- de banco é somente tenant_admin; a presença nominal em platform_admin vive no catálogo/censo (catalog.ts
-- e evento RBAC), não numa linha de `role_permissions`. super_admin e todos os demais papéis ficam excluídos.
-- Idempotente: cada INSERT usa ON CONFLICT DO NOTHING.

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('legacy_import:write', 'Executar atos de escrita da migração da própria organização, com auditoria do ator.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'legacy_import:write'
   AND r.key = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;