-- B-LEG-M14-10 F10b: evidence persisted independently of batch state and rollback events.
-- Manual reversal before use: in one transaction, DROP TABLE public.legacy_cutover_states,
-- then DROP FUNCTION public.legacy_cutover_states_guard_evidence(). Preserve confirmed evidence.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "legacy_cutover_states" (
  "tenant_id" UUID NOT NULL,
  "import_batch_id" UUID NOT NULL,
  "batch_ref" TEXT NOT NULL,
  "snapshot_sha256" TEXT NOT NULL,
  "manifest_sha256" TEXT NOT NULL,
  "approved_head" TEXT NOT NULL,
  "contract_version" TEXT NOT NULL,
  "transformer_version" TEXT NOT NULL,
  "phase" TEXT NOT NULL DEFAULT 'BEFORE_OPEN',
  "is_current" BOOLEAN NOT NULL DEFAULT FALSE,
  "t0" TEXT,
  "rehearsal_measurement" JSONB,
  CONSTRAINT "legacy_cutover_states_pkey" PRIMARY KEY ("tenant_id", "import_batch_id"),
  CONSTRAINT "legacy_cutover_states_batch_fkey" FOREIGN KEY ("tenant_id", "import_batch_id")
    REFERENCES "legacy_import_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "legacy_cutover_states_phase_chk" CHECK ("phase" IN ('BEFORE_OPEN', 'AFTER_OPEN')),
  CONSTRAINT "legacy_cutover_states_measurement_chk" CHECK (
    "rehearsal_measurement" IS NULL OR jsonb_typeof("rehearsal_measurement") = 'object'
  )
);

CREATE UNIQUE INDEX "legacy_cutover_states_current_tenant_key"
  ON "legacy_cutover_states"("tenant_id") WHERE "is_current";

CREATE FUNCTION public."legacy_cutover_states_guard_evidence"() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legacy cutover evidence cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;

  IF ROW(NEW.tenant_id, NEW.import_batch_id, NEW.batch_ref, NEW.snapshot_sha256, NEW.manifest_sha256,
         NEW.approved_head, NEW.contract_version, NEW.transformer_version)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.import_batch_id, OLD.batch_ref, OLD.snapshot_sha256, OLD.manifest_sha256,
         OLD.approved_head, OLD.contract_version, OLD.transformer_version) THEN
    RAISE EXCEPTION 'legacy cutover identity cannot change' USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD.t0 IS NOT NULL AND NEW.t0 IS DISTINCT FROM OLD.t0 THEN
    RAISE EXCEPTION 'legacy cutover T0 cannot change' USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD.rehearsal_measurement IS NOT NULL
     AND NEW.rehearsal_measurement IS DISTINCT FROM OLD.rehearsal_measurement THEN
    RAISE EXCEPTION 'legacy cutover rehearsal measurement cannot change' USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$guard$;

CREATE TRIGGER "legacy_cutover_states_guard_evidence"
  BEFORE UPDATE OR DELETE ON "legacy_cutover_states"
  FOR EACH ROW EXECUTE FUNCTION public."legacy_cutover_states_guard_evidence"();

ALTER TABLE "legacy_cutover_states" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_cutover_states" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_cutover_states_tenant_isolation" ON "legacy_cutover_states"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
