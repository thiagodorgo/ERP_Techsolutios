BEGIN;

ALTER TABLE economic_group_managers
  ADD COLUMN origin_tenant_id uuid,
  ADD COLUMN origin_user_id uuid,
  ADD CONSTRAINT economic_group_managers_origin_pair_check
    CHECK ((origin_tenant_id IS NULL) = (origin_user_id IS NULL));

COMMIT;
