BEGIN;

ALTER TABLE "provider_connections"
  ADD CONSTRAINT "provider_connections_retired_ck"
  CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL));

COMMIT;
