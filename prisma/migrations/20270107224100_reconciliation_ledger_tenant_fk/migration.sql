-- B-LEG-M05-11 F4: a pendência conserva a organização do livro.
BEGIN;

ALTER TABLE "billing_provider_reconciliations"
  ADD CONSTRAINT "billing_provider_reconciliations_tenant_id_ledger_id_fkey"
  FOREIGN KEY ("tenant_id", "ledger_id") REFERENCES "impound_payment_ledgers"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "billing_provider_reconciliations"
  VALIDATE CONSTRAINT "billing_provider_reconciliations_tenant_id_ledger_id_fkey";

-- O Prisma exige a unicidade do par para representar a relação um-para-um.
CREATE UNIQUE INDEX "billing_provider_reconciliations_tenant_id_ledger_id_key"
  ON "billing_provider_reconciliations"("tenant_id", "ledger_id");

ALTER TABLE "billing_provider_reconciliations"
  DROP CONSTRAINT "billing_provider_reconciliations_ledger_id_fkey";

COMMIT;
