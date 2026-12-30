-- M09-06 G0b: preserva os atos já concedidos a papéis de sistema e papéis das organizações.
BEGIN;

INSERT INTO role_permissions (role_id, permission_id)
SELECT assigned.role_id, screen.id
FROM (VALUES
  ('authority_credentials:manage', 'screen:registry.authorityCredentials'),
  ('provider_vehicles:read', 'screen:registry.providerVehicles'),
  ('provider_vehicles:create', 'screen:registry.providerVehicles')
) AS bindings(action_key, screen_key)
JOIN permissions action ON action.key = bindings.action_key
JOIN role_permissions assigned ON assigned.permission_id = action.id
JOIN permissions screen ON screen.key = bindings.screen_key
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
