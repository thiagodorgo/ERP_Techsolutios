-- B-LEG-M01-05b: reentrada append-only e idempotência da revogação de liberação.
BEGIN;

ALTER TABLE "release_authority_reversals"
  ADD COLUMN "client_action_id" UUID,
  ADD COLUMN "request_hash" CHAR(64),
  ADD CONSTRAINT "release_authority_reversals_action_hash_pair_chk"
    CHECK (("client_action_id" IS NULL) = ("request_hash" IS NULL)),
  ADD CONSTRAINT "release_authority_reversals_request_hash_chk"
    CHECK ("request_hash" IS NULL OR "request_hash" ~ '^[a-f0-9]{64}$');

CREATE UNIQUE INDEX "release_authority_reversals_tenant_actor_action_key" ON "release_authority_reversals"("tenant_id", "actor_user_id", "client_action_id");

CREATE TABLE "impound_reentries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "origin_process_id" UUID NOT NULL,
  "new_process_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "client_action_id" UUID NOT NULL,
  "request_hash" CHAR(64) NOT NULL,
  "reason" TEXT NOT NULL,
  "origin_exit_at" TIMESTAMPTZ(6) NOT NULL,
  "declared_entered_at" TIMESTAMPTZ(6) NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_reentries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_reentries_reason_chk" CHECK ("reason" IN ('ERROR_CORRECTION', 'CUSTODY_EXTENSION', 'NEW_REMOVAL')),
  CONSTRAINT "impound_reentries_request_hash_chk" CHECK ("request_hash" ~ '^[a-f0-9]{64}$')
);

CREATE UNIQUE INDEX "impound_reentries_tenant_id_id_key" ON "impound_reentries"("tenant_id", "id");
CREATE UNIQUE INDEX "impound_reentries_tenant_actor_action_key" ON "impound_reentries"("tenant_id", "actor_id", "client_action_id");
CREATE UNIQUE INDEX "impound_reentries_tenant_origin_key" ON "impound_reentries"("tenant_id", "origin_process_id");
CREATE UNIQUE INDEX "impound_reentries_tenant_id_new_process_id_key" ON "impound_reentries"("tenant_id", "new_process_id");

ALTER TABLE "impound_reentries" ADD CONSTRAINT "impound_reentries_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_reentries" ADD CONSTRAINT "impound_reentries_tenant_id_origin_process_id_fkey"
  FOREIGN KEY ("tenant_id", "origin_process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_reentries" ADD CONSTRAINT "impound_reentries_tenant_id_new_process_id_fkey"
  FOREIGN KEY ("tenant_id", "new_process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "impound_reentries" ADD CONSTRAINT "impound_reentries_tenant_id_actor_id_fkey"
  FOREIGN KEY ("tenant_id", "actor_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION impound_reentries_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'impound_reentries is append-only: % is forbidden', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "impound_reentries_block_mutation" BEFORE UPDATE OR DELETE ON "impound_reentries"
  FOR EACH ROW EXECUTE FUNCTION impound_reentries_block_mutation();

ALTER TABLE "impound_reentries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_reentries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_reentries_tenant_isolation" ON "impound_reentries"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
