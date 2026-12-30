-- B-MARGEM-SPLIT (d15marg) · etapa 2 · D-DONO-2912-SPLIT-58H-E-DUAS-REGRAS / D-DONO-2912-TAXA-DA-PLATAFORMA-SO-PELO-STRIPE.
-- Livro de lançamentos IMUTÁVEL de margem da plataforma sobre pagamento de veículo. Uma obrigação por parcela
-- econômica, UNIQUE(tenant, pagamento canônico, parcela), independente do canal. Percentual e margem CONGELAM na
-- emissão da guia (aqui a regra de origem é gravada com id, versão e taxa e NUNCA é relida depois).
-- Só recebe lançamento de pagamento pelo Stripe com divisão (etapas 6+); balcão/maquininha/Pix direto/dinheiro
-- NUNCA escrevem aqui (aparecem só no relatório, com margem estimada marcada "não cobrada").
BEGIN;

CREATE TABLE "vehicle_margin_ledger_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "canonical_payment_ref" TEXT NOT NULL,
  "installment" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "paid_at" TIMESTAMPTZ(6) NOT NULL,
  "competence_month" DATE NOT NULL,
  "base_cents" BIGINT NOT NULL,
  "rate_id" UUID NOT NULL,
  "rate_version" INTEGER NOT NULL,
  "rate_percent" DECIMAL(9,6) NOT NULL,
  "margin_cents" BIGINT NOT NULL,
  "fee_cents" BIGINT NOT NULL,
  "gross_cents" BIGINT NOT NULL,
  "modality" TEXT NOT NULL,
  "evidence" JSONB NOT NULL,
  "adjustment_of_entry_id" UUID,
  "adjustment_event_ref" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "vehicle_margin_ledger_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "vehicle_margin_ledger_entries_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "vehicle_margin_ledger_entries_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "vehicle_margin_ledger_entries_yard_fkey"
    FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "vehicle_margin_ledger_entries_rate_fkey"
    FOREIGN KEY ("tenant_id", "rate_id") REFERENCES "platform_payout_share_rates"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "vehicle_margin_ledger_entries_adjustment_fkey"
    FOREIGN KEY ("tenant_id", "adjustment_of_entry_id") REFERENCES "vehicle_margin_ledger_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "vehicle_margin_ledger_entries_channel_check" CHECK ("channel" IN ('stripe_direct')),
  CONSTRAINT "vehicle_margin_ledger_entries_installment_check" CHECK ("installment" > 0),
  CONSTRAINT "vehicle_margin_ledger_entries_rate_percent_check" CHECK ("rate_percent" BETWEEN 0 AND 100),
  CONSTRAINT "vehicle_margin_ledger_entries_ref_check" CHECK (char_length(btrim("canonical_payment_ref")) BETWEEN 1 AND 200),
  CONSTRAINT "vehicle_margin_ledger_entries_modality_check" CHECK (char_length(btrim("modality")) BETWEEN 1 AND 80),
  CONSTRAINT "vehicle_margin_ledger_entries_adjustment_pair_check"
    CHECK (("adjustment_of_entry_id" IS NULL) = ("adjustment_event_ref" IS NULL)),
  CONSTRAINT "vehicle_margin_ledger_entries_original_sum_check"
    CHECK ("adjustment_of_entry_id" IS NOT NULL OR "gross_cents" = "base_cents" + "margin_cents" + "fee_cents"),
  CONSTRAINT "vehicle_margin_ledger_entries_original_nonnegative_check"
    CHECK ("adjustment_of_entry_id" IS NOT NULL OR ("base_cents" >= 0 AND "margin_cents" >= 0 AND "fee_cents" >= 0 AND "gross_cents" >= 0))
);

-- Uma obrigação por parcela econômica (originais); ajustes assinados únicos por evento econômico.
CREATE UNIQUE INDEX "vehicle_margin_ledger_entries_original_unique"
  ON "vehicle_margin_ledger_entries" ("tenant_id", "canonical_payment_ref", "installment")
  WHERE "adjustment_of_entry_id" IS NULL;
CREATE UNIQUE INDEX "vehicle_margin_ledger_entries_adjustment_unique"
  ON "vehicle_margin_ledger_entries" ("tenant_id", "adjustment_of_entry_id", "adjustment_event_ref")
  WHERE "adjustment_of_entry_id" IS NOT NULL;

CREATE INDEX "vehicle_margin_ledger_entries_tenant_month_idx"
  ON "vehicle_margin_ledger_entries" ("tenant_id", "competence_month");
CREATE INDEX "vehicle_margin_ledger_entries_tenant_yard_month_idx"
  ON "vehicle_margin_ledger_entries" ("tenant_id", "yard_id", "competence_month");

-- Imutabilidade: DELETE e UPDATE proibidos. Ajuste é um novo lançamento assinado ligado ao original.
CREATE FUNCTION "vehicle_margin_ledger_entries_guard_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'vehicle_margin_ledger_entry_immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "vehicle_margin_ledger_entries_history_trigger"
BEFORE UPDATE OR DELETE ON "vehicle_margin_ledger_entries"
FOR EACH ROW EXECUTE FUNCTION "vehicle_margin_ledger_entries_guard_history"();

ALTER TABLE "vehicle_margin_ledger_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vehicle_margin_ledger_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "vehicle_margin_ledger_entries_tenant_isolation" ON "vehicle_margin_ledger_entries"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- ROLLBACK (volta escrita): apaga a tabela e seus objetos.
-- BEGIN;
-- DROP TRIGGER IF EXISTS "vehicle_margin_ledger_entries_history_trigger" ON "vehicle_margin_ledger_entries";
-- DROP FUNCTION IF EXISTS "vehicle_margin_ledger_entries_guard_history"();
-- DROP TABLE IF EXISTS "vehicle_margin_ledger_entries";
-- COMMIT;