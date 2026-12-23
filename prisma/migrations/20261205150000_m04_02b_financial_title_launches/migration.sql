-- B-LEG-M04-02b — lançamento de títulos em parcelas: tabela de atos de lançamento (chave contra
-- duplicidade por organização + ator + client_action_id) e vínculos de parcela/origem/forma no título.
-- Somente estruturas aditivas; nenhuma linha existente é alterada (as colunas novas nascem nulas).
BEGIN;

CREATE TABLE "financial_title_launches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "direction" TEXT NOT NULL,
  "installments_count" INTEGER NOT NULL,
  "total_amount" DECIMAL(12,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BRL',
  "client_action_id" TEXT NOT NULL,
  "request_fingerprint" TEXT NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "financial_title_launches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_title_launches_direction_chk" CHECK ("direction" IN ('receivable','payable')),
  CONSTRAINT "financial_title_launches_count_chk" CHECK ("installments_count" BETWEEN 1 AND 999),
  CONSTRAINT "financial_title_launches_total_chk" CHECK ("total_amount" > 0),
  CONSTRAINT "financial_title_launches_action_chk" CHECK (char_length("client_action_id") BETWEEN 1 AND 120)
);

CREATE UNIQUE INDEX "financial_title_launches_tenant_id_id_key" ON "financial_title_launches"("tenant_id", "id");
-- Idempotência do ato de lançar: organização + ator + chave do cliente (mesma regra do §6 do contrato).
CREATE UNIQUE INDEX "financial_title_launches_actor_action_key" ON "financial_title_launches"("tenant_id", "created_by", "client_action_id");

ALTER TABLE "financial_title_launches" ADD CONSTRAINT "financial_title_launches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_titles" ADD COLUMN "launch_id" UUID;
ALTER TABLE "financial_titles" ADD COLUMN "installment_number" INTEGER;
ALTER TABLE "financial_titles" ADD COLUMN "installment_total" INTEGER;
ALTER TABLE "financial_titles" ADD COLUMN "origin_category_id" UUID;
ALTER TABLE "financial_titles" ADD COLUMN "document_type_id" UUID;

-- Os três vínculos de parcela nascem e morrem juntos: ou tudo nulo (título sem lançamento, como nas
-- linhas que já existem), ou os três preenchidos com 1 <= installment_number <= installment_total.
ALTER TABLE "financial_titles" ADD CONSTRAINT "financial_titles_installment_chk" CHECK (
  ("launch_id" IS NULL AND "installment_number" IS NULL AND "installment_total" IS NULL)
  OR (
    "launch_id" IS NOT NULL
    AND "installment_number" IS NOT NULL
    AND "installment_total" IS NOT NULL
    AND "installment_number" >= 1
    AND "installment_number" <= "installment_total"
  )
);
ALTER TABLE "financial_titles" ADD CONSTRAINT "financial_titles_tenant_id_launch_id_fkey" FOREIGN KEY ("tenant_id", "launch_id") REFERENCES "financial_title_launches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Origem das contas (categoria kind=ORIGEM). FK simples, mesma forma de financial_category_id: a
-- categoria pode ser global (tenant_id nulo); o isolamento é a validação do serviço + RLS da categoria.
ALTER TABLE "financial_titles" ADD CONSTRAINT "financial_titles_origin_category_id_fkey" FOREIGN KEY ("origin_category_id") REFERENCES "financial_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Forma de pagamento prevista (cadastro DocumentType, #697): FK composta tenant-scoped.
ALTER TABLE "financial_titles" ADD CONSTRAINT "financial_titles_tenant_id_document_type_id_fkey" FOREIGN KEY ("tenant_id", "document_type_id") REFERENCES "document_types"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "financial_titles_tenant_launch_installment_key" ON "financial_titles"("tenant_id", "launch_id", "installment_number");
CREATE INDEX "financial_titles_tenant_id_launch_id_idx" ON "financial_titles"("tenant_id", "launch_id");
CREATE INDEX "financial_titles_tenant_id_origin_category_id_idx" ON "financial_titles"("tenant_id", "origin_category_id");
CREATE INDEX "financial_titles_tenant_id_document_type_id_idx" ON "financial_titles"("tenant_id", "document_type_id");

-- Tabela só-inserção: o ato de lançar nunca muda depois de gravado (molde external_lookup_calls).
CREATE OR REPLACE FUNCTION financial_title_launches_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation';
END;
$$;
CREATE TRIGGER "financial_title_launches_block_mutation" BEFORE UPDATE OR DELETE ON "financial_title_launches" FOR EACH ROW EXECUTE FUNCTION financial_title_launches_block_mutation();

ALTER TABLE "financial_title_launches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_title_launches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_title_launches_tenant_isolation" ON "financial_title_launches" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- ROLLBACK (descida da fatia 02b — só o que ela criou; NÃO é destrutiva para dado anterior ao bloco,
-- mas apaga os vínculos de parcela criados depois dele; em produção a volta é decisão do dono, §9.2):
-- DROP INDEX IF EXISTS "financial_titles_tenant_id_document_type_id_idx";
-- DROP INDEX IF EXISTS "financial_titles_tenant_id_origin_category_id_idx";
-- DROP INDEX IF EXISTS "financial_titles_tenant_id_launch_id_idx";
-- DROP INDEX IF EXISTS "financial_titles_tenant_launch_installment_key";
-- ALTER TABLE "financial_titles" DROP CONSTRAINT IF EXISTS "financial_titles_tenant_id_document_type_id_fkey";
-- ALTER TABLE "financial_titles" DROP CONSTRAINT IF EXISTS "financial_titles_origin_category_id_fkey";
-- ALTER TABLE "financial_titles" DROP CONSTRAINT IF EXISTS "financial_titles_tenant_id_launch_id_fkey";
-- ALTER TABLE "financial_titles" DROP CONSTRAINT IF EXISTS "financial_titles_installment_chk";
-- ALTER TABLE "financial_titles" DROP COLUMN IF EXISTS "document_type_id";
-- ALTER TABLE "financial_titles" DROP COLUMN IF EXISTS "origin_category_id";
-- ALTER TABLE "financial_titles" DROP COLUMN IF EXISTS "installment_total";
-- ALTER TABLE "financial_titles" DROP COLUMN IF EXISTS "installment_number";
-- ALTER TABLE "financial_titles" DROP COLUMN IF EXISTS "launch_id";
-- DROP TABLE IF EXISTS "financial_title_launches";
-- DROP FUNCTION IF EXISTS financial_title_launches_block_mutation();
