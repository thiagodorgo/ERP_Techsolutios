-- B-LEG-M01-11 (fatia 11a) — provisiona a chave `impound:read_dashboard` no banco (painel operacional do pátio).
-- Q25 = A (D-DONO-0512-Q1-Q29-NA-RECOMENDACAO): a chave espelha `impound:read` para os papéis já autorizados,
-- limitados ao escopo de pátio/unidade do ator; finance/inventory/support NÃO recebem.
--
-- Aditiva e idempotente (ON CONFLICT DO NOTHING). Apenas a permissão de TELA/leitura; a rota continua exigindo
-- `impound:read` E `impound:read_dashboard`. Papéis de tenant (manager, technician, field_dispatcher, viewer,
-- operator, field_technician, auditor) são sincronizados por provision-rbac.ts a partir do catálogo em código.
--
-- ROLLBACK (manual):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key = 'impound:read_dashboard';
--   DELETE FROM permissions WHERE key = 'impound:read_dashboard';

BEGIN;

INSERT INTO permissions (key, description)
VALUES ('impound:read_dashboard', 'Leitura do painel operacional de pátios.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND p.key = 'impound:read_dashboard'
   AND r.key IN (
     'super_admin', 'platform_admin', 'tenant_admin',
     'legacy_consultation', 'legacy_management_consultation', 'legacy_yard_operator',
     'legacy_release_operator', 'legacy_yard_supervisor', 'legacy_unit_manager',
     'legacy_unit_authority_manager'
   )
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;