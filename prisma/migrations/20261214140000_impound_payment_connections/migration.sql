-- B-LEG-M03-05a — domínio e BD da cobrança on-line da taxa de pátio (Pix/cartão). As tabelas de
-- CONEXÃO (payment_connections, payment_connection_parties, payment_service_prices) faltavam na
-- main (C1 mediu) e nascem aqui, junto com a coluna de idempotência `client_action_id` em
-- `impound_payment_intents`. Migração ADITIVA: sem DROP, sem retificação de dados existentes.
-- Boleto NÃO nasce aqui: PORTÃO FECHADO (reconciliação REC/RBAC_MATRIX + P-3). A conta da
-- plataforma NÃO é representável (o pátio nunca cobra nela). `PaymentServicePrice` só versiona
-- preço AUTORIZADO — o valor da cobrança deriva do ledger M03-03 e da margem M05, nunca do body.
-- As FKs a partir de `impound_payment_intents` para as conexões continuam fora (nascem com o
-- resolvedor real, REC-04/M-REC-14), como o comentário da migração dos intents já anunciava.
BEGIN;

-- (A) Idempotência do intent de pagamento: organização + ator (created_by) + chave do cliente.
-- Replay com a mesma chave devolve o intent original; corpo diverso com a mesma chave é recusado
-- (409) pelo serviço ANTES de qualquer escrita. `created_by` é NULLABLE (auditoria genérica),
-- então o índice é parcial e só amarra linhas em que ator E chave existem (ator nulo não é chave).
ALTER TABLE "impound_payment_intents" ADD COLUMN "client_action_id" TEXT;
ALTER TABLE "impound_payment_intents" ADD CONSTRAINT "impound_payment_intents_client_action_chk"
  CHECK (char_length("client_action_id") BETWEEN 1 AND 120);
CREATE UNIQUE INDEX "impound_payment_intents_actor_action_client_key"
  ON "impound_payment_intents"("tenant_id", "created_by", "client_action_id")
  WHERE "client_action_id" IS NOT NULL AND "created_by" IS NOT NULL;

-- (B) Conexão de pagamento da organização/grupo. `provider` e `scope` são allowlists da aplicação
-- (a porta real valida); `methods` é o subconjunto efetivamente habilitado — NUNCA vazio.
CREATE TABLE "payment_connections" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "methods" TEXT[] NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payment_connections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_connections_provider_chk" CHECK (char_length("provider") BETWEEN 1 AND 60),
  CONSTRAINT "payment_connections_scope_chk" CHECK ("scope" IN ('organization', 'group')),
  CONSTRAINT "payment_connections_methods_chk" CHECK (
    "methods" <@ ARRAY['pix','credit_card','debit_card']::text[] AND cardinality("methods") > 0
  )
);

-- (C) Membros do grupo cobertos pela conexão de grupo. Uma linha por membro; nunca dupla.
CREATE TABLE "payment_connection_parties" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "connection_id" UUID NOT NULL,
  "member_tenant_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payment_connection_parties_pkey" PRIMARY KEY ("id")
);

-- (D) Preço de serviço AUTORIZADO (uma versão imutável por linha). `connection_id` nulo = preço
-- global da organização; não nulo = preço de uma conexão específica. Moeda SEMPRE BRL.
CREATE TABLE "payment_service_prices" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "connection_id" UUID,
  "service_code" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BRL',
  "unit_amount" DECIMAL(12,2) NOT NULL,
  "effective_from" TIMESTAMPTZ(6) NOT NULL,
  "authorized_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payment_service_prices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_service_prices_service_code_chk" CHECK (char_length("service_code") BETWEEN 1 AND 60),
  CONSTRAINT "payment_service_prices_currency_chk" CHECK ("currency" = 'BRL'),
  CONSTRAINT "payment_service_prices_unit_amount_chk" CHECK ("unit_amount" >= 0)
);

CREATE UNIQUE INDEX "payment_connections_tenant_id_id_key" ON "payment_connections"("tenant_id", "id");
CREATE INDEX "payment_connections_tenant_id_provider_idx" ON "payment_connections"("tenant_id", "provider");

CREATE UNIQUE INDEX "payment_connection_parties_tenant_id_id_key" ON "payment_connection_parties"("tenant_id", "id");
CREATE UNIQUE INDEX "payment_connection_parties_member_key" ON "payment_connection_parties"("tenant_id", "connection_id", "member_tenant_id");
CREATE INDEX "payment_connection_parties_tenant_id_connection_id_idx" ON "payment_connection_parties"("tenant_id", "connection_id");

CREATE UNIQUE INDEX "payment_service_prices_tenant_id_id_key" ON "payment_service_prices"("tenant_id", "id");
CREATE INDEX "payment_service_prices_tenant_id_connection_id_service_code_effective_from_idx" ON "payment_service_prices"("tenant_id", "connection_id", "service_code", "effective_from");

-- FKs tenant-first RESTRICT: a conexão, suas partes e seus preços nascem e morrem com a MESMA
-- organização (nunca referência cruzada entre tenants).
ALTER TABLE "payment_connections" ADD CONSTRAINT "payment_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payment_connection_parties" ADD CONSTRAINT "payment_connection_parties_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_connection_parties" ADD CONSTRAINT "payment_connection_parties_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "payment_connections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_connection_parties" ADD CONSTRAINT "payment_connection_parties_member_tenant_id_fkey" FOREIGN KEY ("member_tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payment_service_prices" ADD CONSTRAINT "payment_service_prices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_service_prices" ADD CONSTRAINT "payment_service_prices_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "payment_connections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS ENABLE + FORCE: a regra só enxerga/grava linhas do tenant do contexto autenticado.
ALTER TABLE "payment_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_connections" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_connections_tenant_isolation" ON "payment_connections" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "payment_connection_parties" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_connection_parties" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_connection_parties_tenant_isolation" ON "payment_connection_parties" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "payment_service_prices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_service_prices" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_service_prices_tenant_isolation" ON "payment_service_prices" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;

-- ROLLBACK (descida da fatia 05a — só o que ela criou; em produção a volta é compensação funcional e a execução deste runbook é decisão do dono):
-- DROP TABLE IF EXISTS "payment_service_prices";
-- DROP TABLE IF EXISTS "payment_connection_parties";
-- DROP TABLE IF EXISTS "payment_connections";
-- DROP INDEX IF EXISTS "impound_payment_intents_actor_action_client_key";
-- ALTER TABLE "impound_payment_intents" DROP CONSTRAINT IF EXISTS "impound_payment_intents_client_action_chk";
-- ALTER TABLE "impound_payment_intents" DROP COLUMN IF EXISTS "client_action_id";