-- B-GRV-AVULSO-REENVIO — trava de reenvio do lançamento AVULSO (title_id NULL).
-- O índice único de 20260812000000 é (tenant_id, title_id, client_action_id): no avulso o title_id
-- é NULL e NULL não colide no Postgres — o reenvio da mesma chave gravava duas vezes (dinheiro
-- duplicado). A trava nova é um índice único PARCIAL em (tenant_id, client_action_id) que só cobre
-- linhas ATIVAS (deleted_at IS NULL) e SEM título: o estorno/eliminação libera a chave (T-07) e a
-- baixa de título segue no índice antigo (T-06). Nenhum ator entra na chave (created_by é anulável
-- em linhas legadas); a comparação de ator/dados vive no serviço (replay × 409 opaco).
--
-- A migração NUNCA apaga, soma ou falha em cima de duplicados: a cópia mais antiga de cada chave
-- repetida MANTÉM a chave; as demais ganham o sufixo ':repetido:<id>' (valor, conta, data e
-- competência intocados). O laço é por organização com set_config(...) — o papel de runtime é
-- NOBYPASSRLS e sem o contexto RLS não enxerga linha nenhuma (M-12 mata T-09).
--
-- ROLLBACK (manual / executado pelo drill — nunca pelo deploy):
--   BEGIN;
--   DROP INDEX IF EXISTS "financial_entries_avulso_client_action_active_key";
--   UPDATE "financial_entries"
--      SET client_action_id = split_part(client_action_id, ':repetido:', 1)
--    WHERE client_action_id LIKE '%:repetido:%';
--   COMMIT;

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
