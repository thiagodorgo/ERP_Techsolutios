-- B-SEG-FINANCEIRO-CARIMBO (F1, servidor) — carimbo do pátio do dinheiro que já existia sem pátio.
-- Duas tabelas NOVAS, só de acréscimo; nenhuma linha existente é alterada. O carimbo original do plano
-- (20261224010000) estava vencido na base e foi recarimbado para 20261225200000 por ordem do mandato.
--
--   financial_yard_stamp_batches — um LOTE de marcação (rascunho → aplicado → desfeito), com modo
--     (certain|manual), situação, quem criou/aplicou/desfez e a justificativa do desfazer.
--   financial_yard_stamp_items  — uma LINHA de lote por registro da família (título, cheque ou lançamento),
--     com o pátio proposto (NULL = "geral da empresa"), origem, prova (só ids) e situação.
--
-- Isolamento: RLS ENABLE + FORCE nas duas tabelas, chaves compostas por organização (tenant_id, id) no
-- padrão da casa. Índice parcial: um registro só pode estar `applied` uma vez.
BEGIN;

-- ---------------------------------------------------------------------------
-- Lote de marcação
-- ---------------------------------------------------------------------------
CREATE TABLE "financial_yard_stamp_batches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "created_by" UUID,
  "applied_by" UUID,
  "applied_at" TIMESTAMPTZ(6),
  "undone_by" UUID,
  "undone_at" TIMESTAMPTZ(6),
  "undo_reason" TEXT,
  -- §3.2 — confirmação de "esta conta era deste pátio": [{ family_id, account_id, reason, at, by }].
  -- O vínculo novo NÃO nasce; é só o registro da decisão da pessoa, no lote e na trilha.
  "former_account_confirmations" JSONB NOT NULL DEFAULT '[]',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "financial_yard_stamp_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_yard_stamp_batches_mode_chk" CHECK ("mode" IN ('certain','manual')),
  CONSTRAINT "financial_yard_stamp_batches_status_chk" CHECK ("status" IN ('draft','applied','undone'))
);

CREATE UNIQUE INDEX "financial_yard_stamp_batches_tenant_id_id_key" ON "financial_yard_stamp_batches"("tenant_id", "id");
CREATE INDEX "financial_yard_stamp_batches_tenant_id_status_created_at_idx" ON "financial_yard_stamp_batches"("tenant_id", "status", "created_at");

ALTER TABLE "financial_yard_stamp_batches" ADD CONSTRAINT "financial_yard_stamp_batches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Linha de lote (um registro da família)
-- ---------------------------------------------------------------------------
CREATE TABLE "financial_yard_stamp_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "batch_id" UUID NOT NULL,
  "family_id" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "record_id" UUID NOT NULL,
  "proposed_yard_id" UUID,
  "origin" TEXT NOT NULL,
  "proof" JSONB NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'proposed',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "financial_yard_stamp_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_yard_stamp_items_type_chk" CHECK ("type" IN ('title','cheque','entry')),
  CONSTRAINT "financial_yard_stamp_items_status_chk" CHECK ("status" IN ('proposed','excluded','applied','changed','undone','kept'))
);

CREATE UNIQUE INDEX "financial_yard_stamp_items_tenant_id_id_key" ON "financial_yard_stamp_items"("tenant_id", "id");
-- Um registro financeiro só pode estar aplicado UMA vez (mesmo tipo, mesmo id): o índice parcial que o
-- Prisma não modela (padrão da casa para unique parcial).
CREATE UNIQUE INDEX "financial_yard_stamp_items_tenant_type_record_applied_key" ON "financial_yard_stamp_items"("tenant_id", "type", "record_id") WHERE "status" = 'applied';
CREATE INDEX "financial_yard_stamp_items_tenant_id_batch_id_idx" ON "financial_yard_stamp_items"("tenant_id", "batch_id");

ALTER TABLE "financial_yard_stamp_items" ADD CONSTRAINT "financial_yard_stamp_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_yard_stamp_items" ADD CONSTRAINT "financial_yard_stamp_items_tenant_id_batch_id_fkey" FOREIGN KEY ("tenant_id", "batch_id") REFERENCES "financial_yard_stamp_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- RLS — ENABLE + FORCE nas duas tabelas
-- ---------------------------------------------------------------------------
ALTER TABLE "financial_yard_stamp_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_yard_stamp_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_yard_stamp_batches_tenant_isolation" ON "financial_yard_stamp_batches" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "financial_yard_stamp_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_yard_stamp_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_yard_stamp_items_tenant_isolation" ON "financial_yard_stamp_items" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- down
--   DROP POLICY IF EXISTS "financial_yard_stamp_items_tenant_isolation" ON "financial_yard_stamp_items";
--   DROP POLICY IF EXISTS "financial_yard_stamp_batches_tenant_isolation" ON "financial_yard_stamp_batches";
--   DROP TABLE IF EXISTS "financial_yard_stamp_items";
--   DROP TABLE IF EXISTS "financial_yard_stamp_batches";