-- B-LEG-M03-04a — ATO de quitação manual no balcão (fluxos 015/025 do legado): vínculo
-- processo–título–lançamento–recibo com chave de idempotência (organização + ator + client_action_id)
-- e fingerprint do pedido, mais as linhas do ledger REALMENTE quitadas pelo ato (uma baixa por linha;
-- pagamento parcial nunca vira baixa integral). Migração ADITIVA: sem DROP, sem retroagir dados,
-- nenhuma tabela existente é alterada. RLS ENABLE+FORCE nas duas tabelas novas.
BEGIN;

CREATE TABLE "impound_manual_settlements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "request_fingerprint" TEXT NOT NULL,
  "title_id" UUID NOT NULL,
  "entry_id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "payment_method" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "paid_at" TIMESTAMPTZ(6) NOT NULL,
  "receipt_snapshot" JSONB NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_manual_settlements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_manual_settlements_action_chk" CHECK (char_length("client_action_id") BETWEEN 1 AND 120),
  CONSTRAINT "impound_manual_settlements_fingerprint_chk" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "impound_manual_settlements_amount_chk" CHECK ("amount" > 0),
  CONSTRAINT "impound_manual_settlements_method_chk" CHECK ("payment_method" IN ('cash','pix','boleto','card','transfer'))
);

CREATE TABLE "impound_manual_settlement_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "settlement_id" UUID NOT NULL,
  "charge_id" UUID NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_manual_settlement_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_manual_settlement_lines_amount_chk" CHECK ("amount" >= 0)
);

CREATE UNIQUE INDEX "impound_manual_settlements_tenant_id_id_key" ON "impound_manual_settlements"("tenant_id", "id");
-- Idempotência do ato: organização + ator + chave do cliente. Replay com o mesmo fingerprint devolve o
-- recibo original; corpo diverso com a mesma chave é recusado (409) pelo serviço ANTES de qualquer escrita.
CREATE UNIQUE INDEX "impound_manual_settlements_actor_action_key" ON "impound_manual_settlements"("tenant_id", "actor_user_id", "client_action_id");
-- Um ato por recebimento: o lançamento financeiro não pode ser reaproveitado por segunda quitação.
CREATE UNIQUE INDEX "impound_manual_settlements_entry_key" ON "impound_manual_settlements"("tenant_id", "entry_id");
CREATE INDEX "impound_manual_settlements_tenant_id_process_id_paid_at_idx" ON "impound_manual_settlements"("tenant_id", "process_id", "paid_at");

CREATE UNIQUE INDEX "impound_manual_settlement_lines_tenant_id_id_key" ON "impound_manual_settlement_lines"("tenant_id", "id");
-- UMA baixa por linha do ledger: linha quitada por um ato não pode ser quitada de novo por outro.
CREATE UNIQUE INDEX "impound_manual_settlement_lines_charge_key" ON "impound_manual_settlement_lines"("tenant_id", "charge_id");
CREATE INDEX "impound_manual_settlement_lines_tenant_id_settlement_id_idx" ON "impound_manual_settlement_lines"("tenant_id", "settlement_id");

ALTER TABLE "impound_manual_settlements" ADD CONSTRAINT "impound_manual_settlements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- FKs compostas tenant-first RESTRICT: o ato nasce e morre com o processo, o título, o recebimento e a
-- conta da MESMA organização (nunca referência cruzada entre tenants).
ALTER TABLE "impound_manual_settlements" ADD CONSTRAINT "impound_manual_settlements_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_manual_settlements" ADD CONSTRAINT "impound_manual_settlements_tenant_id_title_id_fkey" FOREIGN KEY ("tenant_id", "title_id") REFERENCES "financial_titles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_manual_settlements" ADD CONSTRAINT "impound_manual_settlements_tenant_id_entry_id_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "financial_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_manual_settlements" ADD CONSTRAINT "impound_manual_settlements_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "financial_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "impound_manual_settlement_lines" ADD CONSTRAINT "impound_manual_settlement_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_manual_settlement_lines" ADD CONSTRAINT "impound_manual_settlement_lines_tenant_id_settlement_id_fkey" FOREIGN KEY ("tenant_id", "settlement_id") REFERENCES "impound_manual_settlements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_manual_settlement_lines" ADD CONSTRAINT "impound_manual_settlement_lines_tenant_id_charge_id_fkey" FOREIGN KEY ("tenant_id", "charge_id") REFERENCES "process_charges"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tabelas só-inserção: o ato de quitação nunca é retificado nem apagado (estorno será contra-lançamento
-- auditado com ligação ao ato original, B-LEG-M03-08). Molde: financial_title_launches_block_mutation.
CREATE OR REPLACE FUNCTION impound_manual_settlements_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation';
END;
$fn$;
CREATE TRIGGER "impound_manual_settlements_block_mutation" BEFORE UPDATE OR DELETE ON "impound_manual_settlements" FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();
CREATE TRIGGER "impound_manual_settlement_lines_block_mutation" BEFORE UPDATE OR DELETE ON "impound_manual_settlement_lines" FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();

ALTER TABLE "impound_manual_settlements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_manual_settlements" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_manual_settlements_tenant_isolation" ON "impound_manual_settlements" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "impound_manual_settlement_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_manual_settlement_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_manual_settlement_lines_tenant_isolation" ON "impound_manual_settlement_lines" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- ROLLBACK (descida da fatia 04a — só o que ela criou; em produção a volta é compensação funcional e
-- a execução deste runbook é decisão do dono):
-- DROP TRIGGER IF EXISTS "impound_manual_settlement_lines_block_mutation" ON "impound_manual_settlement_lines";
-- DROP TRIGGER IF EXISTS "impound_manual_settlements_block_mutation" ON "impound_manual_settlements";
-- DROP FUNCTION IF EXISTS impound_manual_settlements_block_mutation();
-- DROP TABLE IF EXISTS "impound_manual_settlement_lines";
-- DROP TABLE IF EXISTS "impound_manual_settlements";