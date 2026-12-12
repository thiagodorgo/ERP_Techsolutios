BEGIN;

ALTER TABLE "yard_price_sheets"
  ADD CONSTRAINT "yard_price_sheets_tenant_yard_id_key"
  UNIQUE ("tenant_id", "yard_id", "id");

ALTER TABLE "yard_price_sheet_items"
  ADD CONSTRAINT "yard_price_sheet_items_tenant_sheet_id_key"
  UNIQUE ("tenant_id", "yard_price_sheet_id", "id");

CREATE TABLE "payout_recipients" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "display_name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING_ACCOUNT',
  "payment_account_ref" TEXT,
  "account_confirmed_at" TIMESTAMPTZ(6),
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payout_recipients_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_recipients_status_check"
    CHECK ("status" IN ('PENDING_ACCOUNT', 'ACTIVE', 'INACTIVE')),
  CONSTRAINT "payout_recipients_active_account_check"
    CHECK (
      "status" <> 'ACTIVE'
      OR ("payment_account_ref" IS NOT NULL AND "account_confirmed_at" IS NOT NULL)
    ),
  CONSTRAINT "payout_recipients_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_recipients_tenant_yard_fkey"
    FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_recipients_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "payout_recipients_tenant_yard_id_key" UNIQUE ("tenant_id", "yard_id", "id")
);

CREATE INDEX "payout_recipients_tenant_yard_status_idx"
  ON "payout_recipients" ("tenant_id", "yard_id", "status");

CREATE TABLE "payout_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "scope" TEXT NOT NULL,
  "yard_price_sheet_id" UUID,
  "price_sheet_item_id" UUID,
  "recipient_id" UUID NOT NULL,
  "percentage" DECIMAL(9,6) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 0,
  "supersedes_rule_id" UUID,
  "reason" TEXT NOT NULL,
  "confirmed_by" UUID,
  "confirmed_at" TIMESTAMPTZ(6),
  "effective_from" TIMESTAMPTZ(6),
  "effective_to" TIMESTAMPTZ(6),
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payout_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_rules_scope_check" CHECK ("scope" IN ('YARD', 'YARD_ITEM')),
  CONSTRAINT "payout_rules_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  CONSTRAINT "payout_rules_percentage_check" CHECK ("percentage" >= 0 AND "percentage" <= 100),
  CONSTRAINT "payout_rules_scope_reference_check" CHECK (
    ("scope" = 'YARD' AND "yard_price_sheet_id" IS NULL AND "price_sheet_item_id" IS NULL)
    OR
    ("scope" = 'YARD_ITEM' AND "yard_price_sheet_id" IS NOT NULL AND "price_sheet_item_id" IS NOT NULL)
  ),
  CONSTRAINT "payout_rules_version_check" CHECK (
    ("status" = 'DRAFT' AND "version" = 0)
    OR ("status" IN ('ACTIVE', 'ARCHIVED') AND "version" >= 0)
  ),
  CONSTRAINT "payout_rules_active_confirmation_check" CHECK (
    "status" <> 'ACTIVE'
    OR ("version" > 0 AND "confirmed_by" IS NOT NULL AND "confirmed_at" IS NOT NULL AND "effective_from" IS NOT NULL)
  ),
  CONSTRAINT "payout_rules_effective_order_check" CHECK (
    "effective_to" IS NULL
    OR ("effective_from" IS NOT NULL AND "effective_to" >= "effective_from")
  ),
  CONSTRAINT "payout_rules_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_rules_tenant_yard_fkey"
    FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_rules_tenant_yard_recipient_fkey"
    FOREIGN KEY ("tenant_id", "yard_id", "recipient_id")
    REFERENCES "payout_recipients"("tenant_id", "yard_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_rules_tenant_yard_sheet_fkey"
    FOREIGN KEY ("tenant_id", "yard_id", "yard_price_sheet_id")
    REFERENCES "yard_price_sheets"("tenant_id", "yard_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_rules_tenant_sheet_item_fkey"
    FOREIGN KEY ("tenant_id", "yard_price_sheet_id", "price_sheet_item_id")
    REFERENCES "yard_price_sheet_items"("tenant_id", "yard_price_sheet_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_rules_tenant_supersedes_fkey"
    FOREIGN KEY ("tenant_id", "supersedes_rule_id")
    REFERENCES "payout_rules"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_rules_tenant_id_id_key" UNIQUE ("tenant_id", "id")
);

CREATE INDEX "payout_rules_tenant_yard_scope_status_idx"
  ON "payout_rules" ("tenant_id", "yard_id", "scope", "status");

CREATE INDEX "payout_rules_tenant_item_status_idx"
  ON "payout_rules" ("tenant_id", "price_sheet_item_id", "status");

CREATE INDEX "payout_rules_tenant_recipient_idx"
  ON "payout_rules" ("tenant_id", "recipient_id");

CREATE UNIQUE INDEX "payout_rules_active_yard_key"
  ON "payout_rules" ("tenant_id", "yard_id")
  WHERE "status" = 'ACTIVE' AND "scope" = 'YARD';

CREATE UNIQUE INDEX "payout_rules_active_yard_item_key"
  ON "payout_rules" ("tenant_id", "yard_id", "price_sheet_item_id")
  WHERE "status" = 'ACTIVE' AND "scope" = 'YARD_ITEM';

CREATE UNIQUE INDEX "payout_rules_version_yard_key"
  ON "payout_rules" ("tenant_id", "yard_id", "version")
  WHERE "scope" = 'YARD' AND "version" > 0;

CREATE UNIQUE INDEX "payout_rules_version_yard_item_key"
  ON "payout_rules" ("tenant_id", "yard_id", "price_sheet_item_id", "version")
  WHERE "scope" = 'YARD_ITEM' AND "version" > 0;

CREATE FUNCTION "payout_rules_guard_immutable_content"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW."id", NEW."tenant_id", NEW."yard_id", NEW."scope", NEW."yard_price_sheet_id",
    NEW."price_sheet_item_id", NEW."recipient_id", NEW."percentage", NEW."version",
    NEW."supersedes_rule_id", NEW."reason", NEW."confirmed_by", NEW."confirmed_at",
    NEW."effective_from", NEW."created_by", NEW."created_at"
  ) IS DISTINCT FROM ROW(
    OLD."id", OLD."tenant_id", OLD."yard_id", OLD."scope", OLD."yard_price_sheet_id",
    OLD."price_sheet_item_id", OLD."recipient_id", OLD."percentage", OLD."version",
    OLD."supersedes_rule_id", OLD."reason", OLD."confirmed_by", OLD."confirmed_at",
    OLD."effective_from", OLD."created_by", OLD."created_at"
  ) THEN
    RAISE EXCEPTION 'payout_rule_content_is_immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'ARCHIVED' OR NEW."status" <> 'ARCHIVED' THEN
    RAISE EXCEPTION 'payout_rule_status_transition_invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "payout_rules_immutable_content_trigger"
BEFORE UPDATE ON "payout_rules"
FOR EACH ROW EXECUTE FUNCTION "payout_rules_guard_immutable_content"();

CREATE FUNCTION "payout_rules_guard_eligible_recipient"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  recipient_status TEXT;
  recipient_account TEXT;
  recipient_confirmed_at TIMESTAMPTZ;
BEGIN
  IF NEW."status" <> 'ACTIVE' THEN
    RETURN NEW;
  END IF;
  SELECT "status", "payment_account_ref", "account_confirmed_at"
    INTO recipient_status, recipient_account, recipient_confirmed_at
    FROM "payout_recipients"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "yard_id" = NEW."yard_id"
      AND "id" = NEW."recipient_id";
  IF recipient_status IS DISTINCT FROM 'ACTIVE'
    OR recipient_account IS NULL
    OR recipient_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'payout_recipient_not_eligible' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "payout_rules_eligible_recipient_trigger"
BEFORE INSERT OR UPDATE OF "status", "recipient_id" ON "payout_rules"
FOR EACH ROW EXECUTE FUNCTION "payout_rules_guard_eligible_recipient"();

-- Sem DELETE fisico de regra, versao ou recebedor: a regra sai de cena por status, nunca some da tabela.
CREATE FUNCTION "payout_guard_no_physical_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'payout_physical_delete_forbidden' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "payout_rules_no_delete_trigger"
BEFORE DELETE ON "payout_rules"
FOR EACH ROW EXECUTE FUNCTION "payout_guard_no_physical_delete"();

CREATE TRIGGER "payout_recipients_no_delete_trigger"
BEFORE DELETE ON "payout_recipients"
FOR EACH ROW EXECUTE FUNCTION "payout_guard_no_physical_delete"();

ALTER TABLE "payout_recipients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_recipients" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_recipients_tenant_isolation" ON "payout_recipients"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

ALTER TABLE "payout_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_rules_tenant_isolation" ON "payout_rules"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

COMMIT;
