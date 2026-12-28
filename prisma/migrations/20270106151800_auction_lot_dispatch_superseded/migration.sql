BEGIN;

ALTER TABLE "auction_lot_dispatches"
  DROP CONSTRAINT "auction_lot_dispatches_status_check",
  ADD CONSTRAINT "auction_lot_dispatches_status_check"
    CHECK ("status" IN ('PREPARING', 'READY', 'SENDING', 'SENT', 'CONFIRMED', 'FAILED', 'SUPERSEDED'));

DROP INDEX "auction_lot_dispatches_active_event_key";
CREATE UNIQUE INDEX "auction_lot_dispatches_active_event_key"
  ON "auction_lot_dispatches" ("tenant_id", "event_id")
  WHERE "status" NOT IN ('FAILED', 'SUPERSEDED');

COMMIT;

-- A volta só se aplica enquanto não houver lotes SUPERSEDED. O CHECK antigo
-- recusa a volta com histórico presente e a transação preserva as duas regras.
-- rollback: BEGIN;
-- rollback: ALTER TABLE "auction_lot_dispatches" DROP CONSTRAINT "auction_lot_dispatches_status_check", ADD CONSTRAINT "auction_lot_dispatches_status_check" CHECK ("status" IN ('PREPARING', 'READY', 'SENDING', 'SENT', 'CONFIRMED', 'FAILED'));
-- rollback: DROP INDEX "auction_lot_dispatches_active_event_key";
-- rollback: CREATE UNIQUE INDEX "auction_lot_dispatches_active_event_key" ON "auction_lot_dispatches" ("tenant_id", "event_id") WHERE "status" <> 'FAILED';
-- rollback: COMMIT;
