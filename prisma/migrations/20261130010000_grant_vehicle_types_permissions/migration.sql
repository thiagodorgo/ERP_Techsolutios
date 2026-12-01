-- B-LEG-M12-06 — provisiona `vehicle_types:read` e `vehicle_types:manage` no banco (RBAC persistido).
--
-- Problema que corrige: o gate persistente usa `role_permissions`; sem migração de dados, as rotas
-- /api/v1/vehicle-types respondem 403 para todos os papéis em produção (deploy roda
-- `prisma migrate deploy`, sem `db:seed`).
--
-- Segurança: aditiva e idempotente (ON CONFLICT nos dois passos).
-- Distribuição deliberada (mesma de tags:*): read amplo (manager, operator, field_dispatcher,
-- technician, field_technician, viewer, auditor) + manage para gestão (manager). super_admin e
-- tenant_admin recebem por herança (catálogo integral / sem `platform:`). platform_admin é
-- pseudo-perfil resolvido pela sessão (não existe linha em `roles`).
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key IN ('vehicle_types:read', 'vehicle_types:manage');
--   DELETE FROM permissions WHERE key IN ('vehicle_types:read', 'vehicle_types:manage');

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('vehicle_types:read', 'Ler o cadastro de tipos de veículo (lista/detalhe).'),
  ('vehicle_types:manage', 'Criar e editar tipos de veículo, cada tipo apontando para uma categoria fixa.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'vehicle_types:read'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'operator', 'field_dispatcher', 'technician', 'field_technician', 'viewer', 'auditor')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'vehicle_types:manage'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;