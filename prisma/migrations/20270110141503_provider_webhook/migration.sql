BEGIN;

CREATE TABLE "provider_webhook_routes" (
    "webhook_key_hash" TEXT PRIMARY KEY CHECK ("webhook_key_hash" ~ '^[0-9a-f]{64}$'),
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "connection_kind" TEXT NOT NULL DEFAULT 'payment' CHECK ("connection_kind" = 'payment'),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "revoked_at" TIMESTAMPTZ,
    CONSTRAINT "provider_webhook_routes_connection_fkey"
        FOREIGN KEY ("tenant_id", "connection_id", "connection_kind")
        REFERENCES "provider_connections" ("tenant_id", "id", "kind") ON DELETE RESTRICT
);

CREATE UNIQUE INDEX "provider_webhook_routes_live_connection_key"
    ON "provider_webhook_routes" ("tenant_id", "connection_id") WHERE "revoked_at" IS NULL;

CREATE TABLE "provider_webhook_events" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "connection_kind" TEXT NOT NULL DEFAULT 'payment' CHECK ("connection_kind" = 'payment'),
    "provider_event_id" TEXT NOT NULL,
    "intent_id" UUID,
    "outcome" TEXT NOT NULL,
    "reject_reason" TEXT,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "provider_webhook_events_event_key" UNIQUE ("tenant_id", "connection_id", "provider_event_id"),
    CONSTRAINT "provider_webhook_events_outcome_check" CHECK (
        ("outcome" = 'unmatched' AND "intent_id" IS NULL AND "reject_reason" IS NULL)
        OR ("outcome" = 'accepted' AND "intent_id" IS NOT NULL AND "reject_reason" IS NULL)
        OR ("outcome" = 'rejected' AND "intent_id" IS NOT NULL AND "reject_reason" IS NOT DISTINCT FROM 'cross_connection_event')
    ),
    CONSTRAINT "provider_webhook_events_connection_fkey"
        FOREIGN KEY ("tenant_id", "connection_id", "connection_kind")
        REFERENCES "provider_connections" ("tenant_id", "id", "kind") ON DELETE RESTRICT,
    CONSTRAINT "provider_webhook_events_intent_fkey"
        FOREIGN KEY ("tenant_id", "intent_id")
        REFERENCES "impound_payment_intents" ("tenant_id", "id") ON DELETE RESTRICT
);

ALTER TABLE "provider_webhook_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_webhook_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "provider_webhook_events_tenant_policy" ON "provider_webhook_events"
    USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
