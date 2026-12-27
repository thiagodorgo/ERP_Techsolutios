BEGIN;

CREATE TABLE user_email_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  cancelled_by uuid,
  new_email text NOT NULL,
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_email_changes_tenant_user_idx ON user_email_changes (tenant_id, user_id);
ALTER TABLE user_email_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_email_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY user_email_changes_tenant_isolation ON user_email_changes USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
