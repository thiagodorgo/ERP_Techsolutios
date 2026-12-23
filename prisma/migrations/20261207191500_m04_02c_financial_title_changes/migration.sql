-- B-LEG-M04-02c (§3.8) — histórico de negócio do título: tabela só-inserção gravada NA MESMA
-- transação da alteração (lançar, editar, mudar a situação, excluir). Somente estruturas aditivas;
-- nenhuma linha existente é alterada. A auditoria de segurança (audit_logs) continua como está:
-- são dois registros com fins diferentes.
BEGIN;

CREATE TABLE "financial_title_changes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "title_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "changes" JSONB NOT NULL,
  "actor_user_id" UUID,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "financial_title_changes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_title_changes_kind_chk" CHECK ("kind" IN ('launched','updated','status_changed','deleted'))
);

-- Isolamento: o par (organização, id) é a chave composta que as FKs tenant-scoped da casa exigem.
CREATE UNIQUE INDEX "financial_title_changes_tenant_id_id_key" ON "financial_title_changes"("tenant_id", "id");
-- Leitura do histórico: as linhas de UM título da organização, do mais novo para o mais antigo.
CREATE INDEX "financial_title_changes_tenant_id_title_id_occurred_at_idx" ON "financial_title_changes"("tenant_id", "title_id", "occurred_at");

ALTER TABLE "financial_title_changes" ADD CONSTRAINT "financial_title_changes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- FK composta: o título tem de ser da MESMA organização da linha de histórico (nunca cruza tenant),
-- e RESTRICT impede apagar um título por baixo do próprio histórico.
ALTER TABLE "financial_title_changes" ADD CONSTRAINT "financial_title_changes_tenant_id_title_id_fkey" FOREIGN KEY ("tenant_id", "title_id") REFERENCES "financial_titles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tabela só-inserção (molde financial_title_launches / external_lookup_calls): o histórico é fato
-- passado e nunca muda depois de gravado.
CREATE OR REPLACE FUNCTION financial_title_changes_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation';
END;
$$;
CREATE TRIGGER "financial_title_changes_block_mutation" BEFORE UPDATE OR DELETE ON "financial_title_changes" FOR EACH ROW EXECUTE FUNCTION financial_title_changes_block_mutation();

ALTER TABLE "financial_title_changes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_title_changes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "financial_title_changes_tenant_isolation" ON "financial_title_changes" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- ROLLBACK (descida da fatia 02c — só o que ela criou; apaga as linhas de histórico gravadas depois
-- do bloco; em produção a volta é decisão do dono, §9.2):
-- DROP TRIGGER IF EXISTS "financial_title_changes_block_mutation" ON "financial_title_changes";
-- DROP POLICY IF EXISTS "financial_title_changes_tenant_isolation" ON "financial_title_changes";
-- DROP TABLE IF EXISTS "financial_title_changes";
-- DROP FUNCTION IF EXISTS financial_title_changes_block_mutation();
