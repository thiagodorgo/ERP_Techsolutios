-- B-LEG-M04-01 — fundação financeira: unicidade de classificação financeira por organização entre ATIVOS.
-- A regra do bloco (PLANO/M04.md, B-LEG-M04-01): "descrição/código únicos por organização entre ativos".
-- O M12-08 já deu ao CostCenter a chave [tenant_id, name]; a FinancialCategory nasceu SEM unicidade.
-- Este índice único PARCIAL fecha a lacuna para as categorias da organização (tenant_id NOT NULL),
-- por kind (ORIGEM/HISTORICO são cadastros distintos do velho) e nome, SOMENTE entre linhas ativas:
-- inativar uma categoria libera o nome para uma nova (paridade com o índice parcial de financial_accounts).
-- O catálogo GLOBAL (tenant_id NULL, "empresa 1" do velho) fica FORA do predicado — sua carga é do
-- M14/plataforma e não passa pelo fluxo de tenant. O Prisma não expressa índice único parcial; por isso
-- ele vive SÓ aqui (mesmo precedente de financial_accounts_tenant_id_name_active_key).
--
-- Aditivo: apenas CREATE UNIQUE INDEX. Nenhuma coluna/tabela nova; nenhum dado reescrito.
-- Pré-condição: não pode haver duplicata ativa pré-existente (tenant_id, kind, name) — a tabela nasceu
-- no M12-08 (20261202000000) e o fluxo de tenant ainda não semeou catálogo; em base com duplicata ativa
-- o CREATE falha alto (superfície o dado), sem dedup destrutivo.
--
-- Rollback: DROP INDEX IF EXISTS "financial_categories_tenant_kind_name_active_key";

BEGIN;

CREATE UNIQUE INDEX "financial_categories_tenant_kind_name_active_key"
  ON "financial_categories" ("tenant_id", "kind", "name")
  WHERE "is_active" = true AND "tenant_id" IS NOT NULL;

COMMIT;
