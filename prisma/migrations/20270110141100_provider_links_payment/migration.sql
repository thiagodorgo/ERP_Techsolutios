BEGIN;

-- Abort if the migration role would see a filtered orphan count.
SET LOCAL row_security = off;

ALTER TABLE "impound_payment_intents"
    ADD CONSTRAINT "impound_payment_intents_connection_fkey"
    FOREIGN KEY ("tenant_id", "payment_connection_id", "provider_kind")
    REFERENCES "provider_connections" ("tenant_id", "id", "kind") ON DELETE RESTRICT NOT VALID;

ALTER TABLE "impound_payment_refs"
    ADD CONSTRAINT "impound_payment_refs_connection_fkey"
    FOREIGN KEY ("tenant_id", "payment_connection_id", "provider_kind")
    REFERENCES "provider_connections" ("tenant_id", "id", "kind") ON DELETE RESTRICT NOT VALID,
    ADD CONSTRAINT "impound_payment_refs_intent_fkey"
    FOREIGN KEY ("tenant_id", "intent_id") REFERENCES "impound_payment_intents" ("tenant_id", "id")
    ON DELETE RESTRICT NOT VALID;

-- Identidade comprovada pelo ID, organização, tipo e provedor. Nunca escolher a conta pelo nome.
DO $$
DECLARE
    orphan_connections bigint;
    orphan_references bigint;
BEGIN
    SELECT count(*) INTO orphan_connections
    FROM (
        SELECT tenant_id, payment_connection_id, provider_kind, provider FROM impound_payment_intents
        UNION ALL
        SELECT tenant_id, payment_connection_id, provider_kind, provider FROM impound_payment_refs
    ) AS payment
    LEFT JOIN payment_connections AS legacy
      ON legacy.tenant_id = payment.tenant_id AND legacy.id = payment.payment_connection_id
    LEFT JOIN provider_connections AS target
      ON target.tenant_id = payment.tenant_id AND target.id = payment.payment_connection_id
     AND target.kind = payment.provider_kind AND target.provider = payment.provider
    WHERE payment.payment_connection_id IS NOT NULL
      AND (target.id IS NULL OR legacy.provider IS DISTINCT FROM target.provider AND legacy.id IS NOT NULL);

    SELECT count(*) INTO orphan_references
    FROM impound_payment_refs AS ref
    WHERE NOT EXISTS (
        SELECT 1 FROM impound_payment_intents AS intent
        WHERE intent.tenant_id = ref.tenant_id AND intent.id = ref.intent_id
          AND intent.provider = ref.provider
          AND intent.payment_connection_id IS NOT DISTINCT FROM ref.payment_connection_id
          AND intent.payment_group_id IS NOT DISTINCT FROM ref.payment_group_id
          AND intent.payment_group_connection_id IS NOT DISTINCT FROM ref.payment_group_connection_id
    );

    IF orphan_connections + orphan_references > 0 THEN
        RAISE EXCEPTION 'provider_links_payment: % orphan connections, % orphan references',
            orphan_connections, orphan_references;
    END IF;
END $$;

ALTER TABLE "impound_payment_intents" VALIDATE CONSTRAINT "impound_payment_intents_connection_fkey";
ALTER TABLE "impound_payment_refs" VALIDATE CONSTRAINT "impound_payment_refs_connection_fkey";
ALTER TABLE "impound_payment_refs" VALIDATE CONSTRAINT "impound_payment_refs_intent_fkey";

COMMIT;
