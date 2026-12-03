BEGIN;

ALTER TABLE "users" ADD COLUMN "ui_preferences" JSONB;
ALTER TABLE "parties" ADD COLUMN "notes" TEXT;
ALTER TABLE "party_documents" ADD COLUMN "valid_to" TIMESTAMPTZ(6);
ALTER TABLE "party_kinds" ADD COLUMN "ended_at" TIMESTAMPTZ(6);

INSERT INTO permissions (key, description)
VALUES ('screen:registry.parties', 'Tela classificada no catálogo M11-03.')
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
  AND p.key = 'screen:registry.parties'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
