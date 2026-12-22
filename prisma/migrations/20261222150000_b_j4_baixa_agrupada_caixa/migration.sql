-- B-J4 (etapa A) — baixa agrupada e caixa do dia. Só acréscimo: 3 tabelas novas e colunas de pátio, lote e caixa,
-- todas nulas no que já existe. Lançamento e título antigos ficam SEM pátio (decisão do dono, 21/12: visíveis só para
-- quem vê a organização inteira); nenhuma linha antiga é preenchida aqui.
-- A única carga é a de financial_account_yards, a partir da conta de recebimento que cada pátio já tem. Ela troca o
-- contexto de organização a cada volta: yards e a tabela nova têm FORCE ROW LEVEL SECURITY, e sem isso um papel sem
-- BYPASSRLS leria zero linhas e a carga passaria em silêncio.
-- Se falhar, tudo volta. Sanear e executar:
-- npx prisma migrate resolve --rolled-back 20261222150000_b_j4_baixa_agrupada_caixa
BEGIN;

ALTER TABLE "financial_titles" ADD COLUMN     "yard_id" UUID;
ALTER TABLE "financial_entries" ADD COLUMN     "cash_session_id" UUID,
ADD COLUMN     "settlement_batch_id" UUID,
ADD COLUMN     "yard_id" UUID;
ALTER TABLE "cheques" ADD COLUMN     "settlement_batch_id" UUID,
ADD COLUMN     "yard_id" UUID;
CREATE TABLE "financial_account_yards" (
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "yard_id" UUID NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "financial_account_yards_tenant_account_yard_key" PRIMARY KEY ("tenant_id","account_id","yard_id")
);
CREATE TABLE "financial_settlement_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "yard_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "client_action_id" TEXT NOT NULL,
    "request_fingerprint" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "status" TEXT NOT NULL DEFAULT 'settled',
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "financial_settlement_batches_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "financial_cash_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "yard_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "opening_amount" DECIMAL(12,2) NOT NULL,
    "expected_amount" DECIMAL(12,2),
    "counted_amount" DECIMAL(12,2),
    "difference_amount" DECIMAL(12,2),
    "difference_justification" VARCHAR(500),
    "opened_by" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(6),
    CONSTRAINT "financial_cash_sessions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "financial_account_yards_tenant_yard_account_idx" ON "financial_account_yards"("tenant_id", "yard_id", "account_id");
CREATE INDEX "financial_settlement_batches_tenant_id_yard_id_created_at_idx" ON "financial_settlement_batches"("tenant_id", "yard_id", "created_at");
CREATE UNIQUE INDEX "financial_settlement_batches_tenant_id_id_key" ON "financial_settlement_batches"("tenant_id", "id");
CREATE INDEX "financial_cash_sessions_tenant_id_yard_id_account_id_status_idx" ON "financial_cash_sessions"("tenant_id", "yard_id", "account_id", "status");
CREATE UNIQUE INDEX "financial_cash_sessions_tenant_id_id_key" ON "financial_cash_sessions"("tenant_id", "id");
CREATE INDEX "financial_titles_tenant_id_yard_id_idx" ON "financial_titles"("tenant_id", "yard_id");
CREATE INDEX "financial_entries_tenant_id_yard_id_occurred_at_idx" ON "financial_entries"("tenant_id", "yard_id", "occurred_at");
CREATE INDEX "financial_entries_tenant_id_settlement_batch_id_idx" ON "financial_entries"("tenant_id", "settlement_batch_id");
CREATE INDEX "financial_entries_tenant_id_cash_session_id_idx" ON "financial_entries"("tenant_id", "cash_session_id");
CREATE INDEX "cheques_tenant_id_yard_id_idx" ON "cheques"("tenant_id", "yard_id");
CREATE INDEX "cheques_tenant_id_settlement_batch_id_idx" ON "cheques"("tenant_id", "settlement_batch_id");
ALTER TABLE "financial_titles" ADD CONSTRAINT "financial_titles_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_tenant_id_settlement_batch_id_fkey" FOREIGN KEY ("tenant_id", "settlement_batch_id") REFERENCES "financial_settlement_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_tenant_id_cash_session_id_fkey" FOREIGN KEY ("tenant_id", "cash_session_id") REFERENCES "financial_cash_sessions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_tenant_id_settlement_batch_id_fkey" FOREIGN KEY ("tenant_id", "settlement_batch_id") REFERENCES "financial_settlement_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_account_yards" ADD CONSTRAINT "financial_account_yards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_account_yards" ADD CONSTRAINT "financial_account_yards_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "financial_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_account_yards" ADD CONSTRAINT "financial_account_yards_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_settlement_batches" ADD CONSTRAINT "financial_settlement_batches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_settlement_batches" ADD CONSTRAINT "financial_settlement_batches_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_cash_sessions" ADD CONSTRAINT "financial_cash_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_cash_sessions" ADD CONSTRAINT "financial_cash_sessions_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_cash_sessions" ADD CONSTRAINT "financial_cash_sessions_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "financial_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Regras que o Prisma não expressa
ALTER TABLE "financial_settlement_batches" ADD CONSTRAINT "financial_settlement_batches_direction_check" CHECK ("direction" IN ('in', 'out'));
ALTER TABLE "financial_settlement_batches" ADD CONSTRAINT "financial_settlement_batches_status_check" CHECK ("status" IN ('settled', 'pending_cheque'));
ALTER TABLE "financial_settlement_batches" ADD CONSTRAINT "financial_settlement_batches_action_check" CHECK (char_length("client_action_id") BETWEEN 1 AND 120);
ALTER TABLE "financial_cash_sessions" ADD CONSTRAINT "financial_cash_sessions_status_check" CHECK ("status" IN ('open', 'closed'));
ALTER TABLE "financial_cash_sessions" ADD CONSTRAINT "financial_cash_sessions_opening_check" CHECK ("opening_amount" >= 0);
ALTER TABLE "financial_cash_sessions" ADD CONSTRAINT "financial_cash_sessions_close_shape_check" CHECK (
  ("status" = 'open' AND "closed_at" IS NULL AND "closed_by" IS NULL)
  OR ("status" = 'closed' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL AND "expected_amount" IS NOT NULL
      AND "counted_amount" IS NOT NULL AND "difference_amount" IS NOT NULL
      AND "difference_amount" = "counted_amount" - "expected_amount"
      AND ("difference_amount" = 0 OR "difference_justification" IS NOT NULL))
);
-- Uma chave de envio por usuário: quem decide a corrida de duas repetições com títulos diferentes.
CREATE UNIQUE INDEX "financial_settlement_batches_tenant_actor_action_active_key" ON "financial_settlement_batches"("tenant_id", "actor_user_id", "client_action_id");
CREATE UNIQUE INDEX "financial_cash_sessions_one_open_per_yard_account_key" ON "financial_cash_sessions"("tenant_id", "yard_id", "account_id") WHERE "status" = 'open';

-- Isolamento por organização
ALTER TABLE "financial_account_yards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_account_yards" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_account_yards_tenant_isolation" ON "financial_account_yards"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "financial_settlement_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_settlement_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_settlement_batches_tenant_isolation" ON "financial_settlement_batches"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "financial_cash_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_cash_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_cash_sessions_tenant_isolation" ON "financial_cash_sessions"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- Carga: a conta de recebimento de cada pátio vira um vínculo conta ↔ pátio
DO $j4backfill$
DECLARE v_tenant uuid;
BEGIN
  FOR v_tenant IN SELECT id FROM public.tenants ORDER BY id LOOP
    PERFORM set_config('app.current_tenant_id', v_tenant::text, true);
    INSERT INTO public."financial_account_yards" ("tenant_id", "account_id", "yard_id", "created_by")
    SELECT y."tenant_id", y."financial_account_id", y."id", y."created_by"
      FROM public."yards" y
     WHERE y."tenant_id" = v_tenant AND y."financial_account_id" IS NOT NULL
    ON CONFLICT ("tenant_id", "account_id", "yard_id") DO NOTHING;
  END LOOP;
END $j4backfill$;

COMMIT;

-- VOLTA ATRÁS (só antes de haver lote, caixa ou lançamento com pátio: depois disso ela apaga de qual pátio e de qual
-- caixa é cada dinheiro). Rodar numa transação, nesta ordem:
--   ALTER TABLE "cheques" DROP COLUMN "settlement_batch_id", DROP COLUMN "yard_id";
--   ALTER TABLE "financial_entries" DROP COLUMN "cash_session_id", DROP COLUMN "settlement_batch_id", DROP COLUMN "yard_id";
--   ALTER TABLE "financial_titles" DROP COLUMN "yard_id";
--   DROP TABLE "financial_cash_sessions";
--   DROP TABLE "financial_settlement_batches";
--   DROP TABLE "financial_account_yards";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261222150000_b_j4_baixa_agrupada_caixa';
