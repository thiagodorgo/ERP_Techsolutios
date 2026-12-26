BEGIN;
ALTER TABLE jurisdiction_profiles ADD COLUMN applies_to_all_yards boolean NOT NULL DEFAULT true;
CREATE TABLE jurisdiction_profile_yards (
  tenant_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  yard_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, profile_id, yard_id),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES jurisdiction_profiles (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, yard_id) REFERENCES yards (tenant_id, id) ON DELETE RESTRICT
);
ALTER TABLE jurisdiction_profile_yards ENABLE ROW LEVEL SECURITY;
ALTER TABLE jurisdiction_profile_yards FORCE ROW LEVEL SECURITY;
CREATE POLICY jurisdiction_profile_yards_tenant_isolation ON jurisdiction_profile_yards
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
