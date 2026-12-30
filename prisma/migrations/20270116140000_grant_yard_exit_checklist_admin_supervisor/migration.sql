-- D-DONO-1812-PERMISSOES-LEGADO, decisionRef: decisoes-dono.md:1997-2000.
-- O perfil do sistema antigo nasce com o que fazia (Supervisor de pátio) e o administrador da organização cobre papel
-- ausente. A chave nasceu em 20270114020000, só com o Operador de pátio. Só papel de sistema (tenant_id IS NULL).
-- ROLLBACK (manual, nunca automático):
--   DELETE FROM role_permissions rp USING roles r, permissions p
--    WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
--      AND r.key IN ('tenant_admin', 'legacy_yard_supervisor') AND p.key = 'impound:yard_exit_checklist_execute';
BEGIN;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND r.key IN ('tenant_admin', 'legacy_yard_supervisor')
   AND p.key = 'impound:yard_exit_checklist_execute'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
