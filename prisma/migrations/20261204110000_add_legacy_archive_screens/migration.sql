-- B-LEG-M14-08 — provisiona as chaves de tela novas do arquivo do sistema velho (T1/T4/T8) e da area de espera (T6).
-- Aditiva: insere as permissoes e o allow de tela aos papeis principais; modulo e acao continuam obrigatorios no backend.
BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('screen:tenant.legacyArchive', 'Tela do arquivo do sistema velho (veiculos e patio).'),
  ('screen:tenant.legacyArchiveAccessLog', 'Tela de acessos do sistema antigo.'),
  ('screen:tenant.legacyArchiveMedia', 'Tela do acervo de midia do sistema antigo.'),
  ('screen:tenant.legacyHolds', 'Tela da area de espera da migracao.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND r.key IN (
     'super_admin','platform_admin','tenant_admin',
     'legacy_consultation','legacy_management_consultation','legacy_yard_operator','legacy_release_operator',
     'legacy_yard_supervisor','legacy_unit_manager','legacy_unit_authority_manager','legacy_finance'
   )
   AND p.key = ANY(ARRAY[
     'screen:tenant.legacyArchive',
     'screen:tenant.legacyArchiveAccessLog',
     'screen:tenant.legacyArchiveMedia',
     'screen:tenant.legacyHolds'
   ])
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
