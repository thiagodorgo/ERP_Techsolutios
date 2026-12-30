BEGIN;

ALTER TABLE "provider_change_requests"
  ADD COLUMN "confirmer_designation_id" uuid;

ALTER TABLE "provider_change_requests"
  ADD CONSTRAINT "provider_change_requests_confirmer_designation_fkey"
  FOREIGN KEY ("tenant_id", "confirmer_designation_id")
  REFERENCES "provider_change_confirmers" ("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "provider_change_requests"
  ADD CONSTRAINT "provider_change_requests_designation_ck"
  CHECK ("confirmer_designation_id" IS NULL OR "approval_basis" = 'second_user');

-- A coluna pertence ao pedido e conserva a política existente da organização.
ALTER TABLE "provider_change_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_change_requests" FORCE ROW LEVEL SECURITY;

COMMIT;
