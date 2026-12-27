BEGIN;

-- A contagem deve ver toda a tabela. Mantém a contagem e a criação do índice sob a mesma trava.
SET LOCAL row_security = off;
LOCK TABLE "auction_lot_dispatches" IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  duplicate_events bigint;
BEGIN
  SELECT count(*) INTO duplicate_events
    FROM (
      SELECT "tenant_id", "event_id"
        FROM "auction_lot_dispatches"
       WHERE "status" <> 'FAILED'
       GROUP BY "tenant_id", "event_id"
      HAVING count(*) > 1
    ) AS duplicates;
  IF duplicate_events > 0 THEN
    RAISE EXCEPTION '% leilão(ões) com mais de um envio ativo. Resolva os envios repetidos antes de reaplicar a migração.', duplicate_events;
  END IF;
END $$;

CREATE UNIQUE INDEX "auction_lot_dispatches_active_event_key"
  ON "auction_lot_dispatches" ("tenant_id", "event_id")
  WHERE "status" <> 'FAILED';

COMMIT;

-- Volta: DROP INDEX "auction_lot_dispatches_active_event_key";
