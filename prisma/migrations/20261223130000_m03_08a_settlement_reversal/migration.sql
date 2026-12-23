-- B-LEG-M03-08a — ESTORNO da quitação manual do pátio lançada errada, com o veículo ainda no pátio (fluxo 023).
-- O recibo e as linhas originais NUNCA mudam: o estorno é uma linha própria, só-inserção, ligada ao ato que ela desfaz
-- (motivo, autor e hora). Uma quitação tem no máximo UM estorno. Para o débito poder ser quitado de novo, a
-- unicidade "uma baixa por linha do ledger" deixa de ser um índice cego e passa a ser "um ato VIGENTE por linha":
-- o banco recusa a segunda baixa enquanto a primeira não tiver estorno. Só acréscimo, mais a troca desse índice;
-- nenhuma linha existente é alterada.
BEGIN;

CREATE TABLE "impound_settlement_reversals" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "settlement_id" UUID NOT NULL,
  "title_id" UUID NOT NULL,
  "original_entry_id" UUID NOT NULL,
  "counter_entry_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "request_fingerprint" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "reopened_charge_count" INTEGER NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "impound_settlement_reversals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_settlement_reversals_action_chk" CHECK (char_length("client_action_id") BETWEEN 1 AND 120),
  CONSTRAINT "impound_settlement_reversals_fingerprint_chk" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "impound_settlement_reversals_reason_chk" CHECK (char_length(btrim("reason")) BETWEEN 3 AND 500),
  CONSTRAINT "impound_settlement_reversals_count_chk" CHECK ("reopened_charge_count" > 0)
);

CREATE UNIQUE INDEX "impound_settlement_reversals_tenant_id_id_key" ON "impound_settlement_reversals"("tenant_id", "id");
-- UM estorno por recibo: a segunda tentativa, simultânea ou não, para aqui se passar pelo serviço.
CREATE UNIQUE INDEX "impound_settlement_reversals_settlement_key" ON "impound_settlement_reversals"("tenant_id", "settlement_id");
CREATE UNIQUE INDEX "impound_settlement_reversals_actor_action_key" ON "impound_settlement_reversals"("tenant_id", "actor_user_id", "client_action_id");
CREATE UNIQUE INDEX "impound_settlement_reversals_counter_entry_key" ON "impound_settlement_reversals"("tenant_id", "counter_entry_id");
CREATE INDEX "impound_settlement_reversals_tenant_id_process_id_idx" ON "impound_settlement_reversals"("tenant_id", "process_id");

ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_tenant_id_settlement_id_fkey" FOREIGN KEY ("tenant_id", "settlement_id") REFERENCES "impound_manual_settlements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_tenant_id_title_id_fkey" FOREIGN KEY ("tenant_id", "title_id") REFERENCES "financial_titles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_tenant_id_original_entry_id_fkey" FOREIGN KEY ("tenant_id", "original_entry_id") REFERENCES "financial_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_settlement_reversals" ADD CONSTRAINT "impound_settlement_reversals_tenant_id_counter_entry_id_fkey" FOREIGN KEY ("tenant_id", "counter_entry_id") REFERENCES "financial_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só inserção: a mesma função que já protege o recibo e as linhas dele.
CREATE TRIGGER "impound_settlement_reversals_block_mutation" BEFORE UPDATE OR DELETE ON "impound_settlement_reversals" FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation();

ALTER TABLE "impound_settlement_reversals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_settlement_reversals" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_settlement_reversals_tenant_isolation" ON "impound_settlement_reversals" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- UM ATO VIGENTE POR LINHA. O gatilho trava a cobrança (dois atos ao mesmo tempo esperam um pelo outro; a consulta
-- seguinte já enxerga o que o primeiro confirmou) e recusa se houver baixa da mesma cobrança cujo ato não tenha
-- estorno. O erro é `unique_violation`, o mesmo do índice que ele substitui.
CREATE FUNCTION impound_settlement_line_single_active() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM 1 FROM "process_charges" WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."charge_id" FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM "impound_manual_settlement_lines" l
    WHERE l."tenant_id" = NEW."tenant_id" AND l."charge_id" = NEW."charge_id"
      AND NOT EXISTS (
        SELECT 1 FROM "impound_settlement_reversals" r
        WHERE r."tenant_id" = l."tenant_id" AND r."settlement_id" = l."settlement_id"
      )
  ) THEN
    RAISE EXCEPTION 'charge already has an active settlement' USING ERRCODE='unique_violation', CONSTRAINT='impound_settlement_line_single_active';
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER "impound_settlement_line_single_active" BEFORE INSERT ON "impound_manual_settlement_lines" FOR EACH ROW EXECUTE FUNCTION impound_settlement_line_single_active();

-- A troca: o gatilho acima já está de pé quando o índice cego cai, na mesma transação.
DROP INDEX "impound_manual_settlement_lines_charge_key";
CREATE UNIQUE INDEX "impound_manual_settlement_lines_settlement_charge_key" ON "impound_manual_settlement_lines"("tenant_id", "settlement_id", "charge_id");
CREATE INDEX "impound_manual_settlement_lines_tenant_id_charge_id_idx" ON "impound_manual_settlement_lines"("tenant_id", "charge_id");

COMMIT;

-- ROLLBACK (só o que esta migração criou). SÓ FUNCIONA enquanto nenhuma cobrança tiver sido quitada duas vezes: depois
-- disso a recriação do índice antigo falha, e a volta é por correção para a frente. Rodar dentro de BEGIN/COMMIT;
-- em produção, decisão do dono:
-- DROP TRIGGER IF EXISTS "impound_settlement_line_single_active" ON "impound_manual_settlement_lines";
-- DROP FUNCTION IF EXISTS impound_settlement_line_single_active();
-- DROP INDEX IF EXISTS "impound_manual_settlement_lines_tenant_id_charge_id_idx";
-- DROP INDEX IF EXISTS "impound_manual_settlement_lines_settlement_charge_key";
-- CREATE UNIQUE INDEX "impound_manual_settlement_lines_charge_key" ON "impound_manual_settlement_lines"("tenant_id", "charge_id");
-- DROP TRIGGER IF EXISTS "impound_settlement_reversals_block_mutation" ON "impound_settlement_reversals";
-- DROP TABLE IF EXISTS "impound_settlement_reversals";
