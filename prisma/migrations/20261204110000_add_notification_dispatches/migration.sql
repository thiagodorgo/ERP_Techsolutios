BEGIN;

ALTER TABLE "party_contacts"
  ADD CONSTRAINT "party_contacts_tenant_party_id_key" UNIQUE ("tenant_id", "party_id", "id");

ALTER TABLE "process_notifications"
  ADD COLUMN "issue_note" TEXT,
  ADD CONSTRAINT "process_notifications_tenant_process_id_key" UNIQUE ("tenant_id", "process_id", "id"),
  ADD CONSTRAINT "process_notifications_issue_note_len_chk"
    CHECK ("issue_note" IS NULL OR char_length("issue_note") <= 500);

CREATE TABLE "process_notification_dispatches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "notification_id" UUID NOT NULL,
  "sequence" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "recipient_party_id" UUID,
  "recipient_role" TEXT,
  "recipient_contact_id" UUID,
  "recipient_label" TEXT,
  "ar_number" TEXT,
  "sent_at" TIMESTAMPTZ(6) NOT NULL,
  "returned_at" TIMESTAMPTZ(6),
  "result" TEXT,
  "result_note" TEXT,
  "returned_by" UUID,
  "voided_at" TIMESTAMPTZ(6),
  "voided_by" UUID,
  "void_reason" TEXT,
  "client_action_id" TEXT,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "process_notification_dispatches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "process_notification_dispatches_sequence_chk" CHECK ("sequence" >= 1),
  CONSTRAINT "process_notification_dispatches_recipient_chk" CHECK (
    ("recipient_party_id" IS NULL AND "recipient_role" IS NULL AND "recipient_contact_id" IS NULL)
    OR ("recipient_party_id" IS NOT NULL AND "recipient_role" IS NOT NULL)
  ),
  CONSTRAINT "process_notification_dispatches_return_chk" CHECK (
    ("returned_at" IS NULL AND "result" IS NULL AND "returned_by" IS NULL)
    OR ("returned_at" IS NOT NULL AND "result" IS NOT NULL AND "returned_by" IS NOT NULL
        AND ("returned_at" AT TIME ZONE 'America/Sao_Paulo')::date >= ("sent_at" AT TIME ZONE 'America/Sao_Paulo')::date)
  ),
  CONSTRAINT "process_notification_dispatches_other_note_chk" CHECK (
    "result" IS DISTINCT FROM 'OTHER' OR nullif(btrim("result_note"), '') IS NOT NULL
  ),
  CONSTRAINT "process_notification_dispatches_void_chk" CHECK (
    ("voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
    OR ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL AND nullif(btrim("void_reason"), '') IS NOT NULL)
  )
);

ALTER TABLE "process_notification_dispatches"
  ADD CONSTRAINT "process_notification_dispatches_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "process_notification_dispatches_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "process_notification_dispatches_notification_fkey" FOREIGN KEY ("tenant_id", "process_id", "notification_id") REFERENCES "process_notifications"("tenant_id", "process_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "process_notification_dispatches_party_fkey" FOREIGN KEY ("tenant_id", "recipient_party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "process_notification_dispatches_contact_fkey" FOREIGN KEY ("tenant_id", "recipient_party_id", "recipient_contact_id") REFERENCES "party_contacts"("tenant_id", "party_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "process_notification_dispatches_tenant_id_key" ON "process_notification_dispatches"("tenant_id", "id");
CREATE UNIQUE INDEX "process_notification_dispatches_sequence_key" ON "process_notification_dispatches"("tenant_id", "notification_id", "sequence");
CREATE UNIQUE INDEX "process_notification_dispatches_open_recipient_key"
  ON "process_notification_dispatches"("tenant_id", "notification_id", "recipient_party_id")
  WHERE "returned_at" IS NULL AND "voided_at" IS NULL AND "recipient_party_id" IS NOT NULL;
CREATE UNIQUE INDEX "process_notification_dispatches_client_action_key"
  ON "process_notification_dispatches"("tenant_id", "client_action_id") WHERE "client_action_id" IS NOT NULL;
CREATE INDEX "process_notification_dispatches_process_idx" ON "process_notification_dispatches"("tenant_id", "process_id");
CREATE INDEX "process_notification_dispatches_notification_idx" ON "process_notification_dispatches"("tenant_id", "notification_id");
CREATE INDEX "process_notification_dispatches_recipient_idx" ON "process_notification_dispatches"("tenant_id", "recipient_party_id");

ALTER TABLE "process_notification_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "process_notification_dispatches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "process_notification_dispatches_tenant_isolation" ON "process_notification_dispatches"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

COMMIT;

-- DOWN (manual): DROP TABLE process_notification_dispatches; DROP constraints added above; DROP issue_note.
