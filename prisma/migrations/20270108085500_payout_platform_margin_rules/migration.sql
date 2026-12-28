BEGIN;

CREATE TABLE "payout_platform_margin_rules" (
  "tenant_id" UUID NOT NULL,
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "version" INTEGER NOT NULL,
  "percentage" DECIMAL(9,6) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "effective_from" TIMESTAMPTZ(6) NOT NULL,
  "effective_to" TIMESTAMPTZ(6),
  "reason" TEXT NOT NULL,
  "contract_approved_at" TIMESTAMPTZ(6),
  "contract_approved_by" UUID,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payout_platform_margin_rules_pkey" PRIMARY KEY ("tenant_id", "id"),
  CONSTRAINT "payout_platform_margin_rules_tenant_version_key" UNIQUE ("tenant_id", "version"),
  CONSTRAINT "payout_platform_margin_rules_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payout_platform_margin_rules_version_check" CHECK ("version" > 0),
  CONSTRAINT "payout_platform_margin_rules_percentage_check" CHECK ("percentage" >= 0 AND "percentage" <= 100),
  CONSTRAINT "payout_platform_margin_rules_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  CONSTRAINT "payout_platform_margin_rules_reason_check" CHECK (char_length(btrim("reason")) BETWEEN 1 AND 500),
  CONSTRAINT "payout_platform_margin_rules_effective_order_check"
    CHECK ("effective_to" IS NULL OR "effective_from" < "effective_to"),
  CONSTRAINT "payout_platform_margin_rules_approval_pair_check"
    CHECK (("contract_approved_at" IS NULL) = ("contract_approved_by" IS NULL)),
  CONSTRAINT "payout_platform_margin_rules_active_approval_check"
    CHECK ("status" <> 'ACTIVE' OR "percentage" = 0 OR "contract_approved_at" IS NOT NULL)
);

CREATE INDEX "payout_platform_margin_rules_tenant_status_from_idx"
  ON "payout_platform_margin_rules" ("tenant_id", "status", "effective_from");

-- O arquivamento pode fechar a vigência. O conteúdo da versão e a aprovação publicada são históricos.
CREATE FUNCTION "payout_platform_margin_rules_guard_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payout_margin_history_immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'ARCHIVED'
     OR (OLD.status = 'ACTIVE' AND NEW.status <> 'ARCHIVED')
     OR ROW(NEW.tenant_id, NEW.id, NEW.version, NEW.percentage, NEW.effective_from,
            NEW.reason, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        ROW(OLD.tenant_id, OLD.id, OLD.version, OLD.percentage, OLD.effective_from,
            OLD.reason, OLD.created_by, OLD.created_at)
     OR (OLD.status = 'ACTIVE' AND
         ROW(NEW.contract_approved_at, NEW.contract_approved_by)
         IS DISTINCT FROM ROW(OLD.contract_approved_at, OLD.contract_approved_by)) THEN
    RAISE EXCEPTION 'payout_margin_history_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "payout_platform_margin_rules_history_trigger"
BEFORE UPDATE OR DELETE ON "payout_platform_margin_rules"
FOR EACH ROW EXECUTE FUNCTION "payout_platform_margin_rules_guard_history"();

ALTER TABLE "payout_platform_margin_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_platform_margin_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_platform_margin_rules_tenant_isolation" ON "payout_platform_margin_rules"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
