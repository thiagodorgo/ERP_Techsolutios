-- B-LEG-M10-03 (03d) — leva ao banco a permissão de receber o veículo no pátio (impound:receive). O deploy roda só
-- `prisma migrate deploy`: sem estas linhas a recepção responderia 403 para todos os perfis em produção.
-- Os papéis são exatamente os do catálogo (ROLE_PERMISSIONS). O técnico de campo fica de fora: ele entrega, não recebe.
-- Só papel de SISTEMA (`tenant_id IS NULL`): o papel próprio de uma organização é dela.
-- Aditiva e idempotente. ROLLBACK (manual, nunca automático):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL AND p.key = 'impound:receive';
--   DELETE FROM permissions p WHERE p.key = 'impound:receive'
--      AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = p.id)
--      AND NOT EXISTS (SELECT 1 FROM user_permission_grants g WHERE g.permission_id = p.id);
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('impound:receive', 'Receber o veículo no pátio: confirmar a conferência e registrar a pendência da recepção.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.tenant_id IS NULL
  AND r.key IN (
    'super_admin',
    'platform_admin',
    'tenant_admin',
    'manager',
    'operator',
    'legacy_yard_operator',
    'legacy_release_operator',
    'legacy_yard_supervisor',
    'legacy_unit_manager',
    'legacy_unit_authority_manager'
  )
  AND p.key = 'impound:receive'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
