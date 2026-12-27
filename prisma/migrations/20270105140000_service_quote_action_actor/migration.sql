BEGIN;

-- Orçamentos legados podem ter autor nulo. Uma ação de repetição sempre tem autor.
ALTER TABLE "service_quotes"
  ADD CONSTRAINT "service_quotes_client_action_actor_chk"
  CHECK ("client_action_id" IS NULL OR "created_by" IS NOT NULL);

-- Renova o índice no mesmo commit, conservando nome, chave e proteção das linhas válidas.
DROP INDEX "service_quotes_client_action_key";
CREATE UNIQUE INDEX "service_quotes_client_action_key"
  ON "service_quotes" ("tenant_id", "created_by", "client_action_id")
  WHERE "client_action_id" IS NOT NULL AND "created_by" IS NOT NULL;

COMMIT;
