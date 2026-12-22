-- B-GRV-EXTRATO-AJUSTE-REENVIO — reenviar o ajuste do extrato não desconta nem paga o profissional duas vezes.
--
-- POR QUE: o serviço grava `client_action_id`, mas nenhum índice o usa. O único índice de repetição da tabela
-- (`professional_statement_entries_source_idem_key`, 20260823000000) só vale para lançamento com origem, e o ajuste
-- manual não tem origem: cada reenvio gravava outro grupo de parcelas.
--
-- O QUE FAZ, numa transação só:
--   1. trava a tabela contra gravação (leitura segue). Se a trava não vier em 10 s, a migração falha cedo e sem resto, em
--      vez de deixar quem grava parado atrás dela; basta repetir o deploy (com `prisma migrate resolve --rolled-back`);
--   2. por organização, se houver GRUPOS diferentes com a mesma chave, o mais antigo fica com ela e os outros ganham o
--      sufixo `:repetido:<grupo>` em todas as parcelas. NADA é apagado e nenhum valor, situação ou `updated_at` muda: retirar
--      um lançamento repetido é decisão de gente, pela tela;
--   3. cria o índice único parcial. A parcela entra na chave porque as N parcelas do mesmo ajuste dividem a mesma
--      `client_action_id`; a parcela 1 sempre existe, então dois grupos com a mesma chave sempre colidem.
--
-- A troca de organização a cada volta do laço existe porque a tabela tem FORCE ROW LEVEL SECURITY: sem ela, um papel sem
-- BYPASSRLS veria zero linhas e o índice falharia por repetido.
--
-- VOLTA (executada por `tests/b-grv-extrato-ajuste-reenvio-migration-drill-db.test.ts`; nenhum valor muda):
--   DROP INDEX "professional_statement_entries_action_installment_active_key";
--   e, por organização, sob o GUC dela:
--   UPDATE "professional_statement_entries"
--      SET "client_action_id" = left("client_action_id", length("client_action_id") - length(':repetido:' || "group_id"::text))
--    WHERE "tenant_id" = <organização> AND right("client_action_id", length(':repetido:' || "group_id"::text)) = ':repetido:' || "group_id"::text;
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "professional_statement_entries" IN SHARE ROW EXCLUSIVE MODE;
DO $extrato$
DECLARE v_tenant uuid;
BEGIN
  FOR v_tenant IN SELECT id FROM public.tenants ORDER BY id LOOP
    PERFORM set_config('app.current_tenant_id', v_tenant::text, true);
    WITH grupos AS (
      SELECT client_action_id, group_id,
             row_number() OVER (PARTITION BY client_action_id ORDER BY min(created_at), group_id) AS ordem
        FROM public.professional_statement_entries
       WHERE tenant_id = v_tenant AND client_action_id IS NOT NULL AND deleted_at IS NULL
       GROUP BY client_action_id, group_id
    )
    UPDATE public.professional_statement_entries e
       SET client_action_id = e.client_action_id || ':repetido:' || e.group_id::text
      FROM grupos g
     WHERE e.tenant_id = v_tenant AND e.group_id = g.group_id AND e.client_action_id = g.client_action_id AND g.ordem > 1;
  END LOOP;
END $extrato$;
CREATE UNIQUE INDEX "professional_statement_entries_action_installment_active_key"
  ON "professional_statement_entries" ("tenant_id", "client_action_id", "installment_number")
  WHERE "client_action_id" IS NOT NULL AND "deleted_at" IS NULL;
COMMIT;
