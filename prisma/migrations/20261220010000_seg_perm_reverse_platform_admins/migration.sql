-- B-SEG-PERM-NOVA-BLOQUEADA (F1) — chave nova nasce bloqueada para os administradores.
-- SEG-PERM: admin revogado decisoes-dono.md:1206
-- motivo: financial_entries:reverse fica com tenant_admin, finance e legacy_finance; sai de super_admin e platform_admin.
-- Só dados de vínculo; nenhuma DDL, nenhum objeto novo. Não toca tenant_admin, finance, legacy_finance,
-- outros papéis, permissions nem user_permission_grants. Idempotente: a 2ª execução remove 0 linhas.
--
-- ROLLBACK OPERACIONAL (sob nova decisão do dono): antes do deploy, capture os pares que serão removidos
--   SELECT rp.role_id, rp.permission_id FROM role_permissions rp
--   JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
--   WHERE p.key = 'financial_entries:reverse' AND r.key IN ('super_admin','platform_admin');
-- e, para reverter, reinsira SOMENTE os pares capturados:
--   INSERT INTO role_permissions (role_id, permission_id) VALUES (<role_id>, <permission_id>), ...
--   ON CONFLICT (role_id, permission_id) DO NOTHING;
BEGIN;

-- FAIL-CLOSED sob FORCE RLS: o vínculo de papel por organização também precisa ser visto.
SET LOCAL row_security = off;

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND p.key = 'financial_entries:reverse'
  AND r.key IN ('super_admin','platform_admin')
;

COMMIT;
