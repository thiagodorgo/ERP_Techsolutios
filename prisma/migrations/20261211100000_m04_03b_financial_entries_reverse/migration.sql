-- B-LEG-M04-03b — chave própria de estorno com conservação do direito vigente.
-- Só dados de catálogo e vínculos; nenhuma DDL e nenhum DROP.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('financial_entries:reverse', 'Estornar lançamento de caixa')
ON CONFLICT (key) DO NOTHING;

-- FAIL-CLOSED sob FORCE RLS: sem visibilidade global o PostgreSQL recusa, em vez de copiar zero linhas.
SET LOCAL row_security = off;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM permissions p
JOIN roles r ON r.key = 'super_admin' AND r.tenant_id IS NULL
WHERE p.key = 'financial_entries:reverse'
UNION ALL
SELECT r.id, p.id FROM permissions p
JOIN roles r ON r.key = 'platform_admin' AND r.tenant_id IS NULL
WHERE p.key = 'financial_entries:reverse'
UNION ALL
SELECT r.id, p.id FROM permissions p
JOIN roles r ON r.key = 'tenant_admin' AND r.tenant_id IS NULL
WHERE p.key = 'financial_entries:reverse'
UNION ALL
SELECT r.id, p.id FROM permissions p
JOIN roles r ON r.key = 'finance' AND r.tenant_id IS NULL
WHERE p.key = 'financial_entries:reverse'
UNION ALL
SELECT r.id, p.id FROM permissions p
JOIN roles r ON r.key = 'legacy_finance' AND r.tenant_id IS NULL
WHERE p.key = 'financial_entries:reverse'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT rp.role_id, reverse_permission.id
FROM role_permissions rp
JOIN permissions old_permission ON old_permission.id = rp.permission_id AND old_permission.key = 'financial_entries:update'
JOIN permissions reverse_permission ON reverse_permission.key = 'financial_entries:reverse'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO user_permission_grants (
  tenant_id, user_id, permission_id, effect, reason, starts_at, expires_at, created_by, updated_by
)
SELECT
  old.tenant_id,
  old.user_id,
  reverse_permission.id,
  old.effect,
  '[B-LEG-M04-03b: copiada de financial_entries:update] ' || old.reason,
  old.starts_at,
  old.expires_at,
  old.created_by,
  old.updated_by
FROM user_permission_grants old
JOIN permissions old_permission ON old_permission.id = old.permission_id AND old_permission.key = 'financial_entries:update'
JOIN permissions reverse_permission ON reverse_permission.key = 'financial_entries:reverse'
WHERE old.revoked_at IS NULL
  AND (old.expires_at IS NULL OR old.expires_at > now())
ON CONFLICT (tenant_id, user_id, permission_id, effect) DO NOTHING;

COMMIT;

-- ROLLBACK (runbook; NÃO executado):
-- DELETE FROM user_permission_grants WHERE permission_id = (SELECT id FROM permissions WHERE key = 'financial_entries:reverse');
-- DELETE FROM role_permissions WHERE permission_id = (SELECT id FROM permissions WHERE key = 'financial_entries:reverse');
-- DELETE FROM permissions WHERE key = 'financial_entries:reverse';
