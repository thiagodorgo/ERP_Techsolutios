-- B-LEG-M08-03 — quem retira ligado à pessoa do processo + quem recebe a nota (só aditivo; os campos de texto
-- atuais continuam como retrato). Sem tabela nova: o censo de medição não muda.
BEGIN;

ALTER TABLE "impound_releases" ADD COLUMN "recipient_party_id" UUID;
ALTER TABLE "impound_releases" ADD COLUMN "invoice_recipient_role" TEXT;

ALTER TABLE "impound_releases" ADD CONSTRAINT "impound_releases_invoice_recipient_role_chk"
  CHECK ("invoice_recipient_role" IS NULL OR "invoice_recipient_role" IN ('OWNER','ATTORNEY','DRIVER'));

ALTER TABLE "impound_releases" ADD CONSTRAINT "impound_releases_tenant_id_recipient_party_id_fkey"
  FOREIGN KEY ("tenant_id", "recipient_party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "impound_releases_tenant_id_recipient_party_id_idx" ON "impound_releases"("tenant_id", "recipient_party_id");

COMMIT;
