BEGIN;

ALTER TABLE "financial_entries" ADD COLUMN "financial_category_id" uuid;

ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_financial_category_id_fkey"
  FOREIGN KEY ("financial_category_id") REFERENCES "financial_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "financial_entries_tenant_id_financial_category_id_idx"
  ON "financial_entries" ("tenant_id", "financial_category_id");

COMMIT;
