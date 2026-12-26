-- Trocas são atos do mesmo processo; não alteram dados existentes.
-- Rollback (em uma transação, após descontinuar o uso da tabela):
--   DROP TABLE "yard_transfers";
--   DROP FUNCTION public."yard_transfers_guard_mutation"();
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "yard_transfers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "from_yard_id" UUID NOT NULL,
  "to_yard_id" UUID NOT NULL,
  "from_spot_id" UUID,
  "to_spot_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'IN_TRANSIT',
  "authorization_document_id" UUID NOT NULL,
  "authorization_document_kind" TEXT NOT NULL,
  "authorization_reference" TEXT NOT NULL,
  "authorization_issuer_name" TEXT,
  "authorization_issuer_body" TEXT,
  "same_person_reason" TEXT,
  "reason" TEXT,
  "debt_open_amount" NUMERIC(12,2),
  "debt_snapshot" JSONB,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "closed_at" TIMESTAMPTZ(6),
  "closed_by" UUID,
  "plate_confirmed" BOOLEAN,
  "divergence_note" TEXT,
  "cancel_reason" TEXT,
  CONSTRAINT "yard_transfers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "yard_transfers_different_yards_ck" CHECK ("from_yard_id" <> "to_yard_id"),
  CONSTRAINT "yard_transfers_debt_ck" CHECK ("debt_open_amount" IS NULL OR "debt_open_amount" >= 0),
  CONSTRAINT "yard_transfers_authorization_ck" CHECK (
    ("authorization_document_kind" = 'RELEASE_DOCUMENT' AND "authorization_issuer_name" IS NULL AND "authorization_issuer_body" IS NULL)
    OR ("authorization_document_kind" = 'WRITTEN_ORDER' AND "authorization_issuer_name" IS NOT NULL AND "authorization_issuer_body" IS NOT NULL)
  ),
  CONSTRAINT "yard_transfers_closure_ck" CHECK (
    ("status" = 'IN_TRANSIT' AND "closed_at" IS NULL AND "closed_by" IS NULL AND "plate_confirmed" IS NULL AND "divergence_note" IS NULL AND "cancel_reason" IS NULL)
    OR ("status" = 'RECEIVED' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL AND "plate_confirmed" IS TRUE AND "cancel_reason" IS NULL)
    OR ("status" = 'CANCELLED' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL AND "cancel_reason" IS NOT NULL AND "plate_confirmed" IS NULL AND "divergence_note" IS NULL)
  ),
  CONSTRAINT "yard_transfers_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_process_fk" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_from_yard_fk" FOREIGN KEY ("tenant_id", "from_yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_to_yard_fk" FOREIGN KEY ("tenant_id", "to_yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_from_spot_fk" FOREIGN KEY ("tenant_id", "from_spot_id") REFERENCES "yard_spots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_to_spot_fk" FOREIGN KEY ("tenant_id", "to_spot_id") REFERENCES "yard_spots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_document_fk" FOREIGN KEY ("tenant_id", "authorization_document_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "yard_transfers_closed_by_fk" FOREIGN KEY ("tenant_id", "closed_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "yard_transfers_tenant_id_id_key" ON "yard_transfers"("tenant_id", "id");
CREATE UNIQUE INDEX "yard_transfers_one_open_per_process" ON "yard_transfers"("tenant_id", "process_id") WHERE "status" = 'IN_TRANSIT';
CREATE INDEX "yard_transfers_tenant_document_idx" ON "yard_transfers"("tenant_id", "authorization_document_id");
CREATE INDEX "yard_transfers_tenant_status_idx" ON "yard_transfers"("tenant_id", "status");
CREATE INDEX "yard_transfers_tenant_process_closed_idx" ON "yard_transfers"("tenant_id", "process_id", "closed_at");

CREATE FUNCTION public."yard_transfers_guard_mutation"() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'yard_transfers cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" <> 'IN_TRANSIT' OR NEW."status" NOT IN ('RECEIVED', 'CANCELLED') OR
     (to_jsonb(OLD) - ARRAY['status', 'closed_at', 'closed_by', 'plate_confirmed', 'divergence_note', 'cancel_reason'])
       IS DISTINCT FROM
     (to_jsonb(NEW) - ARRAY['status', 'closed_at', 'closed_by', 'plate_confirmed', 'divergence_note', 'cancel_reason']) THEN
    RAISE EXCEPTION 'yard_transfers can only be closed once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$guard$;
CREATE TRIGGER "yard_transfers_guard_mutation" BEFORE UPDATE OR DELETE ON "yard_transfers"
  FOR EACH ROW EXECUTE FUNCTION public."yard_transfers_guard_mutation"();

ALTER TABLE "yard_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "yard_transfers_tenant_isolation" ON "yard_transfers"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
