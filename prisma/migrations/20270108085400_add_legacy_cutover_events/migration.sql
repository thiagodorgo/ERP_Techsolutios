BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "legacy_cutover_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "import_batch_id" UUID NOT NULL,
  "rollback_id" UUID NOT NULL,
  "sequence_no" INTEGER NOT NULL,
  "phase" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "event_ref" TEXT NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "source_occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "reason_code" TEXT NOT NULL,
  "reason_note" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "previous_hash" TEXT,
  "integrity_sha256" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "legacy_cutover_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legacy_cutover_events_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "legacy_cutover_events_batch_fkey" FOREIGN KEY ("tenant_id", "import_batch_id")
    REFERENCES "legacy_import_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "legacy_cutover_events_sequence_chk" CHECK ("sequence_no" > 0),
  CONSTRAINT "legacy_cutover_events_phase_chk" CHECK ("phase" IN ('BEFORE_OPEN', 'AFTER_OPEN')),
  CONSTRAINT "legacy_cutover_events_event_type_chk" CHECK (
    "event_type" IN ('REQUESTED', 'PLATFORM_APPROVED', 'GROUP_APPROVED', 'FINANCE_APPROVED', 'FINALIZED')
    OR ("phase" = 'BEFORE_OPEN' AND "event_type" IN (
      'PREOPEN_READY', 'PREOPEN_EXECUTED', 'LEGACY_REOPEN_AUTHORIZED', 'LEGACY_REOPEN_CONFIRMED'
    ))
    OR ("phase" = 'AFTER_OPEN' AND "event_type" IN (
      'WRITES_FROZEN', 'EVENTS_CAPTURED', 'REENTRY_PENDING', 'REENTRY_CONFIRMED', 'RECONCILED'
    ))
  ),
  CONSTRAINT "legacy_cutover_events_event_ref_chk" CHECK (
    "event_ref" ~ '^[a-zA-Z0-9_-]{1,80}$'
  ),
  CONSTRAINT "legacy_cutover_events_reason_note_chk" CHECK (
    "reason_note" IS NULL OR (char_length("reason_note") <= 500 AND "reason_note" !~ '[[:cntrl:]]')
  ),
  CONSTRAINT "legacy_cutover_events_metadata_chk" CHECK (jsonb_typeof("metadata") = 'object'),
  CONSTRAINT "legacy_cutover_events_integrity_chk" CHECK ("integrity_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "legacy_cutover_events_previous_hash_chk" CHECK ("previous_hash" IS NULL OR "previous_hash" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "legacy_cutover_events_tenant_id_id_key"
  ON "legacy_cutover_events"("tenant_id", "id");
CREATE UNIQUE INDEX "legacy_cutover_events_rollback_seq_key"
  ON "legacy_cutover_events"("tenant_id", "rollback_id", "sequence_no");
CREATE UNIQUE INDEX "legacy_cutover_events_rollback_action_key"
  ON "legacy_cutover_events"("tenant_id", "rollback_id", "client_action_id");
CREATE INDEX "legacy_cutover_events_batch_rollback_idx"
  ON "legacy_cutover_events"("tenant_id", "import_batch_id", "rollback_id");
CREATE INDEX "legacy_cutover_events_type_date_idx"
  ON "legacy_cutover_events"("tenant_id", "event_type", "source_occurred_at");
CREATE INDEX "legacy_cutover_events_phase_date_idx"
  ON "legacy_cutover_events"("tenant_id", "phase", "source_occurred_at");

CREATE FUNCTION public."legacy_cutover_events_guard_mutation"() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'legacy_cutover_events is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$guard$;
CREATE TRIGGER "legacy_cutover_events_guard_mutation" BEFORE UPDATE OR DELETE ON "legacy_cutover_events"
  FOR EACH ROW EXECUTE FUNCTION public."legacy_cutover_events_guard_mutation"();

ALTER TABLE "legacy_cutover_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_cutover_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_cutover_events_tenant_isolation" ON "legacy_cutover_events"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
