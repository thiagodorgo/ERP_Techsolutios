-- F21 — alcance por pátio da regra de aplicabilidade de vistoria. Coluna nula (= todos os pátios da
-- organização); regras existentes permanecem válidas. O índice do bucket ganha o pátio e fica mais frouxo.
BEGIN;

ALTER TABLE "checklist_applicability_rules"
  ADD COLUMN "yard_id" UUID;

ALTER TABLE "checklist_applicability_rules"
  ADD CONSTRAINT "checklist_applicability_rules_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX "checklist_applicability_rules_bucket_key";
CREATE UNIQUE INDEX "checklist_applicability_rules_bucket_key"
  ON "checklist_applicability_rules" (
    "tenant_id", "service_catalog_id", "service_type", "customer_id", "vehicle_inspection_type", "yard_id", "role"
  ) NULLS NOT DISTINCT
  WHERE "is_active" AND "deleted_at" IS NULL;

COMMIT;
