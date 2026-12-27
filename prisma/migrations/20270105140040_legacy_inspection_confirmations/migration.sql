-- LV — confirmação atual da vistoria antiga, por passagem no pátio.
-- Volta operacional: reverta primeiro o servidor para deixar de ler/escrever a tabela.
-- Preserve os registros para auditoria. Se necessário, a remoção da tabela é uma operação separada.
BEGIN;

CREATE TABLE "legacy_inspection_confirmations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "transfer_seq" INTEGER NOT NULL,
  "confirmed_by" UUID NOT NULL,
  "confirmed_at" TIMESTAMPTZ(6) NOT NULL,
  "available_photo_count" INTEGER NOT NULL,
  "opened_photo_count" INTEGER NOT NULL,
  CONSTRAINT "legacy_inspection_confirmations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legacy_inspection_confirmations_tenant_fkey" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "legacy_inspection_confirmations_process_fkey" FOREIGN KEY ("tenant_id", "process_id")
    REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "legacy_inspection_confirmations_yard_fkey" FOREIGN KEY ("tenant_id", "yard_id")
    REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "legacy_inspection_confirmations_actor_fkey" FOREIGN KEY ("tenant_id", "confirmed_by")
    REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "legacy_inspection_confirmations_photo_counts_ck"
    CHECK ("opened_photo_count" > 0 AND "available_photo_count" >= "opened_photo_count"),
  CONSTRAINT "legacy_inspection_confirmations_transfer_seq_ck" CHECK ("transfer_seq" >= 0)
);

CREATE UNIQUE INDEX "legacy_inspection_confirmations_tenant_process_key"
  ON "legacy_inspection_confirmations"("tenant_id", "process_id");

ALTER TABLE "legacy_inspection_confirmations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_inspection_confirmations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_inspection_confirmations_tenant_isolation" ON "legacy_inspection_confirmations"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
