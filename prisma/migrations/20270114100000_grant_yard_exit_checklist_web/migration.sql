-- D-DONO-2512-OPERADOR-PATIO-SO-WEB, decisionRef: decisoes-dono.md:3135.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('impound:yard_exit_checklist_execute', 'Executar a vistoria de saída no processo do pátio pelo portal web.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL
   AND r.key = 'legacy_yard_operator'
   AND p.key = 'impound:yard_exit_checklist_execute'
ON CONFLICT (role_id, permission_id) DO NOTHING;

DELETE FROM role_permissions rp
 USING roles r, permissions p
 WHERE rp.role_id = r.id AND rp.permission_id = p.id
   AND r.tenant_id IS NULL
   AND r.key = 'legacy_yard_operator'
   AND p.key IN ('impound:yard_checklist_create', 'checklist_runs:create',
                 'checklist_runs:update', 'checklist_runs:complete', 'checklist_runs:acknowledge');

COMMIT;
