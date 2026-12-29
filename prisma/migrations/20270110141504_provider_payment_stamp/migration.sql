BEGIN;

ALTER TABLE "impound_payment_intents"
    ADD COLUMN "provider_source" TEXT,
    ADD COLUMN "provider_kind" TEXT NOT NULL DEFAULT 'payment',
    ADD CONSTRAINT "impound_payment_intents_provider_source_check"
        CHECK ("provider_source" IN ('yard', 'organization_default')),
    ADD CONSTRAINT "impound_payment_intents_provider_kind_check" CHECK ("provider_kind" = 'payment');

ALTER TABLE "impound_payment_refs"
    ADD COLUMN "provider_source" TEXT,
    ADD COLUMN "provider_kind" TEXT NOT NULL DEFAULT 'payment',
    ADD CONSTRAINT "impound_payment_refs_provider_source_check"
        CHECK ("provider_source" IN ('yard', 'organization_default')),
    ADD CONSTRAINT "impound_payment_refs_provider_kind_check" CHECK ("provider_kind" = 'payment');

COMMIT;
