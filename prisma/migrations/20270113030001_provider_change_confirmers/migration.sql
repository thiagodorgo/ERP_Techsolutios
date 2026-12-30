BEGIN;

CREATE TABLE provider_change_confirmers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  user_id UUID NOT NULL,
  designated_basis TEXT NOT NULL,
  designated_by UUID,
  designated_group_id UUID REFERENCES economic_groups(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  designated_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  reason TEXT NOT NULL,
  revoked_at TIMESTAMPTZ(6),
  revoked_basis TEXT,
  revoked_by UUID,
  revoke_reason TEXT,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT provider_change_confirmers_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT provider_change_confirmers_user_fkey FOREIGN KEY (tenant_id, user_id)
    REFERENCES users(tenant_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT provider_change_confirmers_designator_fkey FOREIGN KEY (tenant_id, designated_by)
    REFERENCES users(tenant_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT provider_change_confirmers_revoker_fkey FOREIGN KEY (tenant_id, revoked_by)
    REFERENCES users(tenant_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT provider_change_confirmers_basis_ck CHECK (designated_basis IN ('group_manager', 'platform')),
  CONSTRAINT provider_change_confirmers_designator_ck CHECK (
    ((designated_basis = 'group_manager') = (designated_by IS NOT NULL))
    AND ((designated_basis = 'group_manager') = (designated_group_id IS NOT NULL))
  ),
  CONSTRAINT provider_change_confirmers_not_self_ck CHECK (designated_by IS NULL OR designated_by <> user_id),
  CONSTRAINT provider_change_confirmers_reason_ck CHECK (
    char_length(reason) BETWEEN 10 AND 500 AND (revoke_reason IS NULL OR char_length(revoke_reason) BETWEEN 10 AND 500)
  ),
  CONSTRAINT provider_change_confirmers_revocation_ck CHECK (
    ((revoked_at IS NULL) = (revoked_basis IS NULL))
    AND ((revoked_at IS NULL) = (revoke_reason IS NULL))
    AND (revoked_basis IS NULL OR revoked_basis IN ('group_manager', 'platform'))
    AND ((revoked_basis IS NOT DISTINCT FROM 'group_manager') = (revoked_by IS NOT NULL))
    AND (revoked_at IS NULL OR revoked_at >= designated_at)
  )
);
CREATE UNIQUE INDEX provider_change_confirmers_one_live_key
  ON provider_change_confirmers(tenant_id, user_id) WHERE revoked_at IS NULL;
CREATE INDEX provider_change_confirmers_tenant_revoked_idx ON provider_change_confirmers(tenant_id, revoked_at);

ALTER TABLE provider_change_confirmers ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_change_confirmers FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_change_confirmers_tenant_isolation ON provider_change_confirmers
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- Down de desenvolvimento, em uma transação: DROP TABLE provider_change_confirmers;
