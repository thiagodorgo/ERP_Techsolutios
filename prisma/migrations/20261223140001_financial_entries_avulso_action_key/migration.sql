-- B-GRV-AVULSO-REENVIO — reenviar o lançamento avulso (sem título) não grava o dinheiro duas vezes.
--
-- POR QUE: o índice único de 20260812000000 é (tenant_id, title_id, client_action_id). No avulso o título é nulo e nulo não
-- colide com nulo: o reenvio da mesma chave gravava outra linha. Aquele índice fica como está; ele cuida da baixa de título.
--
-- O QUE FAZ, numa transação só:
--   1. trava a tabela contra gravação (leitura segue). Se a trava não vier em 10 s, falha cedo e sem resto; basta repetir;
--   2. por organização, se a mesma chave já estiver em mais de um avulso ativo, o mais antigo fica com ela e as cópias ganham
--      o sufixo ':repetido:<id>'. NADA é apagado e nenhum valor, conta, data, situação ou `updated_at` muda: retirar uma
--      cópia é decisão de gente, pela tela;
--   3. cria o índice único parcial em (tenant_id, client_action_id), só para avulso ativo com chave. Excluir o lançamento
--      libera a chave; estornar NÃO libera (o original continua ativo). O autor fica fora da chave porque `created_by` pode
--      ser nulo e reabriria o buraco; quem compara autor e dados é o serviço.
--
-- A troca de organização a cada volta do laço existe porque a tabela tem FORCE ROW LEVEL SECURITY: sem ela, um papel sem
-- BYPASSRLS veria zero linhas e o índice falharia por repetido.
--
-- VOLTA (executada por `tests/b-grv-avulso-reenvio-migration-drill-db.test.ts`; nenhum valor muda):
--   DROP INDEX "financial_entries_avulso_client_action_active_key";
--   e, por organização, sob o GUC dela:
--   UPDATE "financial_entries"
--      SET "client_action_id" = left("client_action_id", length("client_action_id") - length(':repetido:' || "id"::text))
--    WHERE "tenant_id" = <organização> AND right("client_action_id", length(':repetido:' || "id"::text)) = ':repetido:' || "id"::text;

BEGIN;

SET LOCAL lock_timeout = '10s';

-- Ninguém grava entre achar os repetidos e criar o índice; leitura continua livre.
LOCK TABLE "financial_entries" IN SHARE ROW EXCLUSIVE MODE;

DO $avulso$
DECLARE v_tenant uuid; v_n bigint; v_total bigint := 0;
BEGIN
  FOR v_tenant IN SELECT id FROM public.tenants ORDER BY id LOOP
    PERFORM set_config('app.current_tenant_id', v_tenant::text, true);
    WITH repetidos AS (
      SELECT id, row_number() OVER (PARTITION BY client_action_id ORDER BY created_at, id) AS ordem
        FROM public.financial_entries
       WHERE tenant_id = v_tenant AND title_id IS NULL AND client_action_id IS NOT NULL AND deleted_at IS NULL
    )
    UPDATE public.financial_entries e
       SET client_action_id = e.client_action_id || ':repetido:' || e.id::text
      FROM repetidos r
     WHERE e.tenant_id = v_tenant AND e.id = r.id AND r.ordem > 1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
  END LOOP;
  RAISE NOTICE 'B-GRV-AVULSO-REENVIO: copias com a chave marcada=% (nenhum valor alterado)', v_total;
END $avulso$;

CREATE UNIQUE INDEX "financial_entries_avulso_client_action_active_key"
  ON "financial_entries" ("tenant_id", "client_action_id")
  WHERE "title_id" IS NULL AND "client_action_id" IS NOT NULL AND "deleted_at" IS NULL;

COMMIT;
