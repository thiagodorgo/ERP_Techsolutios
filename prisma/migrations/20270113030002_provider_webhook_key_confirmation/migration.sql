BEGIN;

-- A proposed route is inactive until the actor confirms the copy. The existing
-- unique index on live routes continues to govern the switch.
ALTER TABLE "provider_webhook_routes" ADD COLUMN "confirmation_id" UUID;

CREATE UNIQUE INDEX "provider_webhook_routes_confirmation_id_key"
    ON "provider_webhook_routes" ("confirmation_id");

COMMIT;
