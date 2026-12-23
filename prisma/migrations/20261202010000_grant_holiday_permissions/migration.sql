-- B-LEG-M12-02 — provisiona `holidays:read` e `holidays:manage` no banco (RBAC persistido).
--
-- Problema que corrige: o gate persistente usa `role_permissions`; sem migração de dados, as rotas
-- /api/v1/holidays respondem 403 para todos os papéis em produção (deploy roda `prisma migrate
-- deploy`, sem `db:seed`).
--
-- Segurança: aditiva e idempotente (ON CONFLICT nos dois passos).
-- Distribuição (leitura do autor, declarada §A6): `holidays:read` amplo — o calendário é catálogo
-- global de leitura ampla (manager, operator, field_dispatcher, technician, field_technician, viewer,
-- auditor e finance); `holidays:manage` restrito a gestão e financeiro (manager, finance), porque
-- alterar feriado afeta o cálculo de diária/prazo (plano 4.2 "só GEST/FIN"). super_admin e
-- tenant_admin recebem por herança (catálogo integral / sem `platform:`). platform_admin é
-- pseudo-perfil resolvido pela sessão (não existe linha em `roles`).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key IN ('holidays:read', 'holidays:manage');
--   DELETE FROM permissions WHERE key IN ('holidays:read', 'holidays:manage');

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('holidays:read', 'Ler o calendário de feriados (lista/detalhe).'),
  ('holidays:manage', 'Criar e editar feriados municipais da organização.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'holidays:read'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'operator', 'field_dispatcher', 'technician', 'field_technician', 'viewer', 'auditor', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'holidays:manage'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;