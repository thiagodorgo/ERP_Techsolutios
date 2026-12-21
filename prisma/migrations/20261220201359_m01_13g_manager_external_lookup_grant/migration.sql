-- B-LEG-M01-13g: concede parties:external_lookup ao papel global manager (Q-13-1 = A). Aditiva e idempotente.
BEGIN;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key='parties:external_lookup'
WHERE r.key='manager' AND r.tenant_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;
COMMIT;
