-- B-LEG-M07-04a: ciclo de vida fiscal, posse de despacho e trilha imutável.
-- A troca do índice preserva todas as notas históricas; só uma situação viva por encargo.
BEGIN;

ALTER TABLE "fiscal_documents"
  ADD COLUMN "number" TEXT,
  ADD COLUMN "access_key" TEXT,
  ADD COLUMN "confirmed_at" TIMESTAMPTZ(6),
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(6),
  ADD COLUMN "rejection_message" TEXT,
  ADD COLUMN "archived_at" TIMESTAMPTZ(6),
  ADD COLUMN "dispatch_generation" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "refresh_lease_until" TIMESTAMPTZ(6),
  ADD COLUMN "refresh_generation" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "next_refresh_at" TIMESTAMPTZ(6),
  ADD COLUMN "cancel_dispatch_state" TEXT NOT NULL DEFAULT 'NONE',
  ADD COLUMN "cancel_lease_until" TIMESTAMPTZ(6),
  ADD COLUMN "cancel_generation" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cancel_action_id" UUID,
  ADD COLUMN "cancel_reason" TEXT,
  ADD COLUMN "cancel_requested_at" TIMESTAMPTZ(6),
  ADD COLUMN "cancel_failure_code" TEXT;

ALTER TABLE "fiscal_documents" DROP CONSTRAINT "fiscal_documents_status_chk";
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_status_chk" CHECK ("status" IN ('DRAFT','PROCESSING','UNKNOWN','CONFIRMED','REJECTED','CANCELLING','CANCELLED'));
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_cancel_dispatch_chk" CHECK ("cancel_dispatch_state" IN ('NONE','PENDING','SENT','UNKNOWN','DONE','FAILED'));
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_cancel_reason_chk" CHECK ("cancel_requested_at" IS NULL OR "cancel_reason" IS NOT NULL);
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_cancel_intent_reason_chk" CHECK ("cancel_dispatch_state" NOT IN ('PENDING','SENT','UNKNOWN') OR (NULLIF(btrim("cancel_reason"), '') IS NOT NULL AND "cancel_requested_at" IS NOT NULL));
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_cancelling_reason_chk" CHECK ("status" <> 'CANCELLING' OR NULLIF(btrim("cancel_reason"), '') IS NOT NULL);
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_cancelling_requested_at_chk" CHECK ("status" <> 'CANCELLING' OR "cancel_requested_at" IS NOT NULL);
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_archive_chk" CHECK ("archived_at" IS NULL OR "status" = 'REJECTED');

DROP INDEX "fiscal_documents_tenant_charge_type_key";
CREATE UNIQUE INDEX "fiscal_documents_live_charge_type_key"
  ON "fiscal_documents" ("tenant_id", "charge_id", "document_type")
  WHERE "status" IN ('DRAFT','PROCESSING','UNKNOWN','CONFIRMED','CANCELLING');
CREATE INDEX "fiscal_documents_tenant_refresh_due_idx" ON "fiscal_documents" ("tenant_id", "refresh_lease_until", "next_refresh_at");
CREATE INDEX "fiscal_documents_tenant_cancel_lease_idx" ON "fiscal_documents" ("tenant_id", "cancel_dispatch_state", "cancel_lease_until");

CREATE TABLE "fiscal_document_actions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "payload_digest" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING',
  "reason" TEXT,
  "stable_key" TEXT,
  "prior_snapshot" JSONB,
  "result" JSONB,
  "generation" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_document_actions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_document_actions_state_chk" CHECK ("state" IN ('PENDING','COMPLETED','FAILED')),
  CONSTRAINT "fiscal_document_actions_action_chk" CHECK ("action" IN ('cancel','archive'))
);
CREATE UNIQUE INDEX "fiscal_document_actions_tenant_id_id_key" ON "fiscal_document_actions" ("tenant_id", "id");
CREATE UNIQUE INDEX "fiscal_document_actions_tenant_actor_action_key" ON "fiscal_document_actions" ("tenant_id", "actor_id", "client_action_id");
CREATE INDEX "fiscal_document_actions_tenant_document_action_idx" ON "fiscal_document_actions" ("tenant_id", "document_id", "action");
ALTER TABLE "fiscal_document_actions" ADD CONSTRAINT "fiscal_document_actions_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_document_actions" ADD CONSTRAINT "fiscal_document_actions_document_fkey" FOREIGN KEY ("tenant_id", "document_id") REFERENCES "fiscal_documents" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_document_actions" ADD CONSTRAINT "fiscal_document_actions_actor_fkey" FOREIGN KEY ("tenant_id", "actor_id") REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_cancel_action_fkey" FOREIGN KEY ("tenant_id", "cancel_action_id") REFERENCES "fiscal_document_actions" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_document_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_document_actions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_document_actions_tenant_isolation" ON "fiscal_document_actions"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE TABLE "fiscal_document_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "from_status" TEXT NOT NULL,
  "to_status" TEXT NOT NULL,
  "actor_id" UUID,
  "reason_code" TEXT,
  "provider_reference" TEXT,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_document_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fiscal_document_events_tenant_id_id_key" ON "fiscal_document_events" ("tenant_id", "id");
CREATE INDEX "fiscal_document_events_tenant_document_occurred_idx" ON "fiscal_document_events" ("tenant_id", "document_id", "occurred_at");
ALTER TABLE "fiscal_document_events" ADD CONSTRAINT "fiscal_document_events_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_document_events" ADD CONSTRAINT "fiscal_document_events_document_fkey" FOREIGN KEY ("tenant_id", "document_id") REFERENCES "fiscal_documents" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_document_events" ADD CONSTRAINT "fiscal_document_events_actor_fkey" FOREIGN KEY ("tenant_id", "actor_id") REFERENCES "users" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_document_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_document_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_document_events_tenant_isolation" ON "fiscal_document_events"
  USING (("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid))
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE FUNCTION fiscal_document_events_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Fiscal document events are immutable' USING ERRCODE = '23001';
END;
$$;
CREATE TRIGGER fiscal_document_events_block_mutation
  BEFORE UPDATE OR DELETE ON "fiscal_document_events"
  FOR EACH ROW EXECUTE FUNCTION fiscal_document_events_block_mutation();

COMMIT;

-- down (MANUAL, somente em base descartável sem dados reais):
--   ALTER TABLE "fiscal_documents" DROP CONSTRAINT "fiscal_documents_cancel_action_fkey";
--   DROP TABLE IF EXISTS "fiscal_document_events";
--   DROP TABLE IF EXISTS "fiscal_document_actions";
--   -- A reversão da troca de índice exige comprovar que não há duas notas históricas por encargo.
