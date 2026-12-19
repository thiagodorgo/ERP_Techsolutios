BEGIN;

-- B-LEG-M07-04a-2: as identidades existem para concessão individual, sem grant por papel.
INSERT INTO permissions (key, description)
VALUES
  ('fiscal_documents:refresh', 'Consultar novamente o estado de um documento fiscal no emissor.'),
  ('fiscal_documents:archive_rejected', 'Arquivar um documento fiscal rejeitado.')
ON CONFLICT (key) DO NOTHING;

-- Revoga somente os quatro grants globais deliberados. Concessões pessoais, auditoria e documentos
-- permanecem intocados; platform_admin pode não existir como linha global em algumas instalações.
DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.id
  AND rp.permission_id = p.id
  AND r.tenant_id IS NULL
  AND r.key IN (
    'super_admin',
    'platform_admin',
    'tenant_admin',
    'legacy_complement_manage_fiscal_documents'
  )
  AND p.key = 'fiscal_documents:cancel';

COMMIT;

-- Volta autorizada: remova somente as identidades criadas por esta migração quando não houver referência.
-- DELETE FROM permissions WHERE key IN ('fiscal_documents:refresh', 'fiscal_documents:archive_rejected')
--   AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.permission_id = permissions.id)
--   AND NOT EXISTS (SELECT 1 FROM user_permission_grants upg WHERE upg.permission_id = permissions.id);
