-- VOLTA operacional, somente após retirar o código que lê a referência:
-- BEGIN;
-- DROP INDEX "authority_removal_requests_tenant_id_photo_target_ref_key";
-- ALTER TABLE "authority_removal_requests" DROP COLUMN "photo_target_ref";
-- COMMIT;

BEGIN;

-- O default volátil atribui um UUID distinto também a cada linha já existente.
ALTER TABLE "authority_removal_requests"
  ADD COLUMN "photo_target_ref" UUID NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX "authority_removal_requests_tenant_id_photo_target_ref_key"
  ON "authority_removal_requests" ("tenant_id", "photo_target_ref");

COMMIT;
