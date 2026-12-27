BEGIN;

-- Orçamentos legados podem ter autor nulo. Uma ação de repetição sempre tem autor.
ALTER TABLE "service_quotes"
  ADD CONSTRAINT "service_quotes_client_action_actor_chk"
  CHECK ("client_action_id" IS NULL OR "created_by" IS NOT NULL);

-- Renova o índice, conservando a chave e a proteção das linhas válidas.
CREATE UNIQUE INDEX "service_quotes_client_action_actor_key"
  ON "service_quotes" ("tenant_id", "created_by", "client_action_id")
  WHERE "client_action_id" IS NOT NULL AND "created_by" IS NOT NULL;

DROP INDEX "service_quotes_client_action_key";

COMMIT;
