-- B-LEG-M04-03d — abatimento separado do caixa, append-only e tenant-scoped.
BEGIN;

ALTER TABLE "financial_titles"
  ADD COLUMN "abatement_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE "financial_titles"
  ADD CONSTRAINT "financial_titles_abatement_settles_check"
  CHECK (abatement_amount >= 0 AND (abatement_amount = 0 OR (status = 'paid' AND paid_amount + abatement_amount = amount)))
  NOT VALID;

DO $$
BEGIN
  ALTER TABLE "financial_titles" VALIDATE CONSTRAINT "financial_titles_abatement_settles_check";
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'financial_titles_abatement_settles_check: legado incompatível; a constraint permanece NOT VALID';
END $$;

CREATE TABLE "financial_title_abatements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "title_id" UUID NOT NULL,
  "settlement_entry_id" UUID NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "reverses_abatement_id" UUID,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "financial_title_abatements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_title_abatements_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "financial_title_abatements_tenant_settlement_key" UNIQUE ("tenant_id", "settlement_entry_id"),
  CONSTRAINT "financial_title_abatements_amount_check" CHECK (amount > 0),
  CONSTRAINT "financial_title_abatements_reason_check" CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  CONSTRAINT "financial_title_abatements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_title_abatements_tenant_title_fkey" FOREIGN KEY ("tenant_id", "title_id") REFERENCES "financial_titles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_title_abatements_tenant_entry_fkey" FOREIGN KEY ("tenant_id", "settlement_entry_id") REFERENCES "financial_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_title_abatements_tenant_reverse_fkey" FOREIGN KEY ("tenant_id", "reverses_abatement_id") REFERENCES "financial_title_abatements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "financial_title_abatements_one_reversal_key" ON "financial_title_abatements" ("tenant_id", "reverses_abatement_id") WHERE reverses_abatement_id IS NOT NULL;
CREATE INDEX "financial_title_abatements_tenant_title_idx" ON "financial_title_abatements" ("tenant_id", "title_id");

CREATE FUNCTION financial_title_abatements_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation';
END;
$$;
CREATE TRIGGER "financial_title_abatements_block_mutation" BEFORE UPDATE OR DELETE ON "financial_title_abatements" FOR EACH ROW EXECUTE FUNCTION financial_title_abatements_block_mutation();

ALTER TABLE "financial_title_abatements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_title_abatements" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_title_abatements_tenant_isolation" ON "financial_title_abatements"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
