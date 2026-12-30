-- B-LEILAO-ENVIO-E-RETORNO (V2) — correção do resultado do leilão confirmada por outra pessoa.
-- Tabela NOVA e aditiva `auction_result_differences`: a importação que traz resultado diferente do gravado cria a
-- diferença PENDENTE; outra pessoa confirma ou recusa o conjunto, com motivo, num ato só (processos travados em
-- ordem de identificador). O valor antigo fica guardado aqui e na cadeia de custódia (AUCTION_RESULT_CORRECTED).
-- Quem propôs não decide (409 self_confirmation_forbidden), salvo o gestor do grupo com motivo (Emenda 2, E2.5),
-- gravado em same_person_reason. RLS ENABLE + FORCE, tenant-first.
-- Carimbo: próximo livre depois do portal do leiloeiro.
-- Rollback (ordem inversa, mesma transação):
--   DROP TABLE "auction_result_differences";

BEGIN;

CREATE TABLE "auction_result_differences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "round_number" INTEGER NOT NULL,
  "import_id" UUID,
  "import_row_number" INTEGER,
  "saved_outcome" TEXT NOT NULL,
  "saved_sold_amount" NUMERIC(12,2),
  "saved_winner_ref" TEXT,
  "saved_sale_note_reference" TEXT,
  "proposed_outcome" TEXT NOT NULL,
  "proposed_sold_amount" NUMERIC(12,2),
  "proposed_winner_ref" TEXT,
  "proposed_sale_note_reference" TEXT,
  "changed_fields" TEXT[] NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "proposed_by" UUID,
  "proposed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "decided_by" UUID,
  "decided_at" TIMESTAMPTZ(6),
  "decision_reason" TEXT,
  "same_person_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_result_differences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_result_differences_round_ck" CHECK ("round_number" >= 1),
  CONSTRAINT "auction_result_differences_outcome_ck" CHECK ("saved_outcome" IN ('SOLD','DESERTED','NO_PAYMENT') AND "proposed_outcome" IN ('SOLD','DESERTED','NO_PAYMENT')),
  CONSTRAINT "auction_result_differences_status_ck" CHECK ("status" IN ('PENDING','CONFIRMED','REJECTED')),
  CONSTRAINT "auction_result_differences_changed_ck" CHECK (array_length("changed_fields", 1) >= 1),
  CONSTRAINT "auction_result_differences_reason_ck" CHECK ("status" = 'PENDING' OR length(btrim(coalesce("decision_reason", ''))) > 0),
  CONSTRAINT "auction_result_differences_decided_ck" CHECK ("status" = 'PENDING' OR ("decided_by" IS NOT NULL AND "decided_at" IS NOT NULL)),
  CONSTRAINT "auction_result_differences_amount_ck" CHECK ("saved_sold_amount" IS NULL OR "saved_sold_amount" >= 0),
  CONSTRAINT "auction_result_differences_proposed_amount_ck" CHECK ("proposed_sold_amount" IS NULL OR "proposed_sold_amount" >= 0),
  CONSTRAINT "auction_result_differences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_result_differences_event_fkey" FOREIGN KEY ("tenant_id", "event_id") REFERENCES "auction_events"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_result_differences_process_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_result_differences_import_fkey" FOREIGN KEY ("tenant_id", "import_id") REFERENCES "auction_result_imports"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_result_differences_tenant_id_id_key" ON "auction_result_differences"("tenant_id", "id");
-- Uma diferença pendente por processo e rodada: reenvios repetidos não empilham pendências.
CREATE UNIQUE INDEX "auction_result_differences_one_pending" ON "auction_result_differences"("tenant_id", "process_id", "round_number") WHERE "status" = 'PENDING';
CREATE INDEX "auction_result_differences_tenant_event_status_idx" ON "auction_result_differences"("tenant_id", "event_id", "status");
CREATE INDEX "auction_result_differences_tenant_process_idx" ON "auction_result_differences"("tenant_id", "process_id");

ALTER TABLE "auction_result_differences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_result_differences" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auction_result_differences_tenant_isolation" ON "auction_result_differences";
CREATE POLICY "auction_result_differences_tenant_isolation" ON "auction_result_differences"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
