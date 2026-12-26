-- B-LEI-RETIRADA-QUITADO — "lote ativo" = PLANNED E não retirado (quitado sai do leilão)
-- Autor: devquitado-2512
-- Aditiva, sem apagar linha. Recria dois índices do leilão; BEGIN/COMMIT explícito.

BEGIN;

-- 1) Um processo só pode ter UM lote ATIVO. Mesmo nome, com o corte a mais (retirado não conta).
DROP INDEX "auction_lots_one_active_process_key";
CREATE UNIQUE INDEX "auction_lots_one_active_process_key"
  ON "auction_lots"("tenant_id","process_id")
  WHERE "status" = 'PLANNED' AND "withdrawn_at" IS NULL;

-- 2) O único (tenant,event,process) vira índice comum: o veículo retirado pode voltar ao MESMO leilão.
DROP INDEX "auction_lots_tenant_id_event_id_process_id_key";
CREATE INDEX "auction_lots_tenant_id_event_id_process_id_idx"
  ON "auction_lots"("tenant_id","event_id","process_id");

COMMIT;

-- Volta (comentada):
--   Exige resolver previamente os lotes repetidos: não podem existir dois lotes do mesmo veículo
--   no mesmo leilão, nem dois PLANNED do mesmo veículo em leilões distintos, mesmo se retirados.
--   Quem executa a volta decide qual lote fica; nenhum lote é apagado automaticamente.
-- BEGIN;
-- CREATE UNIQUE INDEX "auction_lots_tenant_id_event_id_process_id_key" ON "auction_lots"("tenant_id","event_id","process_id");
-- DROP INDEX "auction_lots_tenant_id_event_id_process_id_idx";
-- DROP INDEX "auction_lots_one_active_process_key";
-- CREATE UNIQUE INDEX "auction_lots_one_active_process_key" ON "auction_lots"("tenant_id","process_id") WHERE "status" = 'PLANNED';
-- COMMIT;