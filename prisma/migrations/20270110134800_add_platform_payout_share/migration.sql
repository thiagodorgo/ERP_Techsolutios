BEGIN;

CREATE TABLE "platform_payout_share_rates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "rate_percent" DECIMAL(9,6) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL,
  "supersedes_rate_id" UUID,
  "reason" TEXT NOT NULL,
  "contract_approved_at" TIMESTAMPTZ(6),
  "contract_approved_by" UUID,
  "effective_from" TIMESTAMPTZ(6),
  "effective_to" TIMESTAMPTZ(6),
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_payout_share_rates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_payout_share_rates_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "platform_payout_share_rates_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_payout_share_rates_tenant_supersedes_fkey"
    FOREIGN KEY ("tenant_id", "supersedes_rate_id") REFERENCES "platform_payout_share_rates"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_payout_share_rates_percent_check" CHECK ("rate_percent" BETWEEN 0 AND 100),
  CONSTRAINT "platform_payout_share_rates_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  CONSTRAINT "platform_payout_share_rates_version_check" CHECK ("version" > 0),
  CONSTRAINT "platform_payout_share_rates_reason_check" CHECK (char_length(btrim("reason")) BETWEEN 1 AND 500),
  CONSTRAINT "platform_payout_share_rates_approval_pair_check"
    CHECK (("contract_approved_at" IS NULL) = ("contract_approved_by" IS NULL)),
  CONSTRAINT "platform_payout_share_rates_active_approval_check"
    CHECK ("status" = 'DRAFT' OR "rate_percent" = 0 OR "contract_approved_at" IS NOT NULL),
  CONSTRAINT "platform_payout_share_rates_effective_check"
    CHECK (("status" = 'DRAFT') = ("effective_from" IS NULL)
      AND ("effective_to" IS NULL OR ("status" = 'ARCHIVED' AND "effective_to" >= "effective_from")))
);

CREATE TABLE "platform_payout_share_action_receipts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "action_kind" TEXT NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "request_fingerprint" TEXT NOT NULL,
  "result_rate_id" UUID NOT NULL,
  "result_version" INTEGER NOT NULL,
  "result_http_status" INTEGER NOT NULL,
  "result_public_snapshot" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_payout_share_action_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_payout_share_action_receipts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "platform_payout_share_action_receipts_idempotency_key" UNIQUE ("tenant_id", "actor_user_id", "action_kind", "client_action_id"),
  CONSTRAINT "platform_payout_share_action_receipts_tenant_rate_fkey"
    FOREIGN KEY ("tenant_id", "result_rate_id") REFERENCES "platform_payout_share_rates"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "platform_payout_share_action_receipts_action_kind_check"
    CHECK ("action_kind" IN ('VERSION_CREATE', 'CONTRACT_APPROVE', 'ACTIVATE')),
  CONSTRAINT "platform_payout_share_action_receipts_client_action_check"
    CHECK (char_length("client_action_id") BETWEEN 1 AND 128),
  CONSTRAINT "platform_payout_share_action_receipts_fingerprint_check"
    CHECK (char_length("request_fingerprint") = 64 AND "request_fingerprint" !~ '[^0-9a-f]'),
  CONSTRAINT "platform_payout_share_action_receipts_version_check" CHECK ("result_version" > 0),
  CONSTRAINT "platform_payout_share_action_receipts_status_check"
    CHECK (("action_kind" = 'VERSION_CREATE' AND "result_http_status" = 201)
      OR ("action_kind" IN ('CONTRACT_APPROVE', 'ACTIVATE') AND "result_http_status" = 200)),
  CONSTRAINT "platform_payout_share_action_receipts_snapshot_check"
    CHECK (jsonb_typeof("result_public_snapshot") = 'object')
);

CREATE UNIQUE INDEX "platform_payout_share_rates_one_active"
  ON "platform_payout_share_rates" ("tenant_id") WHERE status = 'ACTIVE';

CREATE INDEX "platform_payout_share_rates_tenant_status_effective_idx"
  ON "platform_payout_share_rates" ("tenant_id", "status", "effective_from");

-- A promoção pode registrar o motivo e o início de vigência. O arquivamento pode fechar a vigência.
CREATE FUNCTION "platform_payout_share_rates_guard_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'platform_payout_share_rate_history_immutable' USING ERRCODE = '23514';
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.rate_percent, NEW.version, NEW.supersedes_rate_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.tenant_id, OLD.rate_percent, OLD.version, OLD.supersedes_rate_id, OLD.created_by, OLD.created_at)
     OR (OLD.status = 'DRAFT' AND NEW.status = 'ARCHIVED')
     OR (OLD.status = 'DRAFT' AND NEW.status = 'DRAFT' AND NEW.reason IS DISTINCT FROM OLD.reason)
     OR (OLD.status = 'DRAFT' AND NEW.status = 'ACTIVE'
         AND ROW(NEW.contract_approved_at, NEW.contract_approved_by)
             IS DISTINCT FROM ROW(OLD.contract_approved_at, OLD.contract_approved_by))
     OR OLD.status = 'ARCHIVED'
     OR (OLD.status = 'ACTIVE' AND (
          NEW.status <> 'ARCHIVED'
          OR ROW(NEW.reason, NEW.effective_from, NEW.contract_approved_at, NEW.contract_approved_by)
             IS DISTINCT FROM ROW(OLD.reason, OLD.effective_from, OLD.contract_approved_at, OLD.contract_approved_by)
     )) THEN
    RAISE EXCEPTION 'platform_payout_share_rate_history_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION "platform_payout_share_action_receipts_guard_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'platform_payout_share_action_receipt_immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "platform_payout_share_rates_history_trigger"
BEFORE UPDATE OR DELETE ON "platform_payout_share_rates"
FOR EACH ROW EXECUTE FUNCTION "platform_payout_share_rates_guard_history"();

CREATE TRIGGER "platform_payout_share_action_receipts_history_trigger"
BEFORE UPDATE OR DELETE ON "platform_payout_share_action_receipts"
FOR EACH ROW EXECUTE FUNCTION "platform_payout_share_action_receipts_guard_history"();

ALTER TABLE "platform_payout_share_rates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform_payout_share_rates" FORCE ROW LEVEL SECURITY;
CREATE POLICY "platform_payout_share_rates_tenant_isolation" ON "platform_payout_share_rates"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "platform_payout_share_action_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform_payout_share_action_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "platform_payout_share_action_receipts_tenant_isolation" ON "platform_payout_share_action_receipts"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
