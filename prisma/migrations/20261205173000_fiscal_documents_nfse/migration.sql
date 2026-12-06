-- B-LEG-M07-02a (plano-B-LEG-M07-02 §2/§5, Emenda E2) — fiscal_documents: reserva de NFS-e por encargo e
-- intenção durável de despacho. ADITIVA e forward-only: nenhuma tabela existente é alterada. A chamada externa
-- NÃO acontece nesta transação (porta NfseIssuerPort; worker com lease fora da tx). TRANSAÇÃO EXPLÍCITA
-- (D-MIGRACAO-COM-TRANSACAO-EXPLICITA). RLS ENABLE+FORCE no molde 20261203020000 (NULLIF no GUC).
-- ROLLBACK (runbook, MANUAL): bloco -- down no fim deste arquivo.
BEGIN;

CREATE TABLE "fiscal_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "charge_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "document_type" TEXT NOT NULL DEFAULT 'NFSE',
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "total_amount" DECIMAL(12,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BRL',
  "recipient_role" TEXT NOT NULL,
  "recipient_snapshot" JSONB NOT NULL,
  "classification_id" UUID NOT NULL,
  "tax_rule_id" UUID NOT NULL,
  "issuer_setting_id" UUID NOT NULL,
  "service_snapshot" JSONB NOT NULL,
  "actor_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "payload_digest" TEXT NOT NULL,
  "dispatch_state" TEXT NOT NULL DEFAULT 'PENDING',
  "dispatch_lease_until" TIMESTAMPTZ(6),
  "external_id" TEXT,
  "issued_at" TIMESTAMPTZ(6),
  "failure_code" TEXT,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "fiscal_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fiscal_documents_type_chk" CHECK ("document_type" = 'NFSE'),
  CONSTRAINT "fiscal_documents_status_chk" CHECK ("status" IN ('DRAFT','PROCESSING','UNKNOWN','CONFIRMED','REJECTED','CANCELLED')),
  CONSTRAINT "fiscal_documents_amount_chk" CHECK ("total_amount" > 0),
  CONSTRAINT "fiscal_documents_dispatch_chk" CHECK ("dispatch_state" IN ('PENDING','LEASED','SENT','UNKNOWN','DONE','REJECTED')),
  CONSTRAINT "fiscal_documents_role_chk" CHECK ("recipient_role" IN ('OWNER','ATTORNEY','DRIVER'))
);

CREATE UNIQUE INDEX "fiscal_documents_tenant_id_id_key" ON "fiscal_documents"("tenant_id","id");
CREATE UNIQUE INDEX "fiscal_documents_tenant_charge_type_key" ON "fiscal_documents"("tenant_id","charge_id","document_type");
CREATE UNIQUE INDEX "fiscal_documents_tenant_actor_action_key" ON "fiscal_documents"("tenant_id","actor_id","client_action_id");
CREATE INDEX "fiscal_documents_tenant_process_created_idx" ON "fiscal_documents"("tenant_id","process_id","created_at");
CREATE INDEX "fiscal_documents_tenant_dispatch_lease_idx" ON "fiscal_documents"("tenant_id","dispatch_state","dispatch_lease_until");

ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_process_fkey" FOREIGN KEY ("tenant_id","process_id") REFERENCES "impound_processes"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_charge_fkey" FOREIGN KEY ("tenant_id","charge_id") REFERENCES "process_charges"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_yard_fkey" FOREIGN KEY ("tenant_id","yard_id") REFERENCES "yards"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_classification_fkey" FOREIGN KEY ("tenant_id","classification_id") REFERENCES "fiscal_service_classifications"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_tax_rule_fkey" FOREIGN KEY ("tenant_id","tax_rule_id") REFERENCES "fiscal_tax_rules"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_issuer_fkey" FOREIGN KEY ("tenant_id","issuer_setting_id") REFERENCES "tenant_fiscal_settings"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fiscal_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "fiscal_documents_tenant_isolation" ON "fiscal_documents"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- down (MANUAL, nunca automático; só em ambiente SEM dado real; psql -v ON_ERROR_STOP=1 --single-transaction -f <down.sql>):
--   DROP TABLE IF EXISTS "fiscal_documents";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261205173000_fiscal_documents_nfse';
--   -- políticas, índices, CHECKs e FKs caem junto com a tabela; nenhuma outra tabela é tocada.