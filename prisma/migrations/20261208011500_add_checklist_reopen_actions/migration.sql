-- B-LEG-M02-10a — recibo durável do ATO de reabrir uma vistoria (D-MIG-PARIDADE-MINIMA; A-04 do plano).
--
-- O que já existia: POST /mobile/checklist-runs/:runId/reopen reabre uma vistoria concluída criando uma
-- NOVA versão vinculada (checklist_runs.reopened_from_run_id, com unique (tenant_id, reopened_from_run_id)).
-- A prova original nunca é editada. O que FALTAVA era a idempotência durável do ATO de reabrir: sem chave, um
-- timeout no app seguido de reenvio — ou um restart do servidor no meio da chamada — deixava o gestor sem
-- saber se a versão já tinha nascido, e o reenvio caía no 409 de dupla reabertura, que é a recusa de "outra
-- pessoa já reabriu", não a de "você já reabriu esta mesma intenção".
--
-- Esta tabela é o recibo desse ato. (tenant_id, actor_id, client_action_id) identifica a intenção do cliente;
-- fingerprint (sha-256 hex do pedido normalizado) separa REPLAY de CONFLITO: mesma chave com o mesmo pedido
-- devolve a versão já gravada, mesma chave com pedido diferente é recusada SEM mutação.
--
-- Molde: 20261205150000_m04_02b_financial_title_launches — a mesma forma de recibo de ato idempotente
-- (organização + ator + client_action_id), só-inserção, com RLS forçado. Estrutura exclusivamente aditiva:
-- nenhuma linha nem coluna existente é alterada.
--
-- ROLLBACK (descida da fatia 10a — apaga só o que ela criou; não toca dado anterior ao bloco):
-- DROP TRIGGER IF EXISTS "checklist_reopen_actions_block_mutation" ON "checklist_reopen_actions";
-- DROP FUNCTION IF EXISTS checklist_reopen_actions_block_mutation();
-- ALTER TABLE "checklist_reopen_actions" DROP CONSTRAINT IF EXISTS "checklist_reopen_actions_tenant_id_successor_run_id_fkey";
-- ALTER TABLE "checklist_reopen_actions" DROP CONSTRAINT IF EXISTS "checklist_reopen_actions_tenant_id_source_run_id_fkey";
-- ALTER TABLE "checklist_reopen_actions" DROP CONSTRAINT IF EXISTS "checklist_reopen_actions_tenant_id_fkey";
-- DROP TABLE IF EXISTS "checklist_reopen_actions";

BEGIN;

CREATE TABLE "checklist_reopen_actions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "source_run_id" UUID NOT NULL,
  "successor_run_id" UUID NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "checklist_reopen_actions_pkey" PRIMARY KEY ("id"),
  -- Mesmo teto do client_action_id da vistoria de pátio (YARD_CLIENT_ACTION_ID_MAX_LENGTH = 128).
  CONSTRAINT "checklist_reopen_actions_action_chk" CHECK (char_length("client_action_id") BETWEEN 1 AND 128),
  -- O fingerprint é canônico (sha-256 em hex minúsculo), então a forma dele também é travada no banco.
  CONSTRAINT "checklist_reopen_actions_fingerprint_chk" CHECK ("fingerprint" ~ '^[0-9a-f]{64}$'),
  -- O recibo aponta a versão ANTERIOR e a que NASCEU dela; nunca a mesma run nas duas pontas.
  CONSTRAINT "checklist_reopen_actions_distinct_runs_chk" CHECK ("source_run_id" <> "successor_run_id")
);

-- Alvo da FK composta tenant-first das duas pontas (mesma forma de impound_process_checklist_links).
CREATE UNIQUE INDEX "checklist_reopen_actions_tenant_id_id_key" ON "checklist_reopen_actions"("tenant_id", "id");
-- Idempotência do ato de reabrir: organização + ator + chave do cliente (§2 do plano, A-04).
CREATE UNIQUE INDEX "checklist_reopen_actions_actor_action_key" ON "checklist_reopen_actions"("tenant_id", "actor_id", "client_action_id");
CREATE INDEX "checklist_reopen_actions_tenant_id_source_run_id_idx" ON "checklist_reopen_actions"("tenant_id", "source_run_id");

ALTER TABLE "checklist_reopen_actions" ADD CONSTRAINT "checklist_reopen_actions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- tenant-first: o recibo não atravessa organização e nenhuma das duas runs some por baixo dele (Restrict).
ALTER TABLE "checklist_reopen_actions" ADD CONSTRAINT "checklist_reopen_actions_tenant_id_source_run_id_fkey" FOREIGN KEY ("tenant_id", "source_run_id") REFERENCES "checklist_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_reopen_actions" ADD CONSTRAINT "checklist_reopen_actions_tenant_id_successor_run_id_fkey" FOREIGN KEY ("tenant_id", "successor_run_id") REFERENCES "checklist_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Recibo é prova: o ato de reabrir nunca muda depois de gravado (molde financial_title_launches).
CREATE OR REPLACE FUNCTION checklist_reopen_actions_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation';
END;
$$;
CREATE TRIGGER "checklist_reopen_actions_block_mutation" BEFORE UPDATE OR DELETE ON "checklist_reopen_actions" FOR EACH ROW EXECUTE FUNCTION checklist_reopen_actions_block_mutation();

ALTER TABLE "checklist_reopen_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "checklist_reopen_actions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "checklist_reopen_actions_tenant_isolation" ON "checklist_reopen_actions" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
