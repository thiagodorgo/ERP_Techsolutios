BEGIN;

INSERT INTO permissions (key, description) VALUES
  ('screen:patios:processo:nfse', 'Acessar a emissão de NFS-e no processo do pátio.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE
  p.key IN ('fiscal_documents:issue', 'screen:patios:processo:nfse')
  AND r.key IN ('tenant_admin', 'manager', 'finance')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
