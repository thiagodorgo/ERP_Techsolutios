BEGIN;

-- Mantém o despacho ativo mais recente de cada OS (id desempata created_at).
-- Cancela os ativos anteriores e registra o status de origem no histórico.
LOCK TABLE "field_dispatches" IN SHARE ROW EXCLUSIVE MODE;

WITH ranked AS (
  SELECT "id", "status" AS previous_status,
    row_number() OVER (PARTITION BY "tenant_id", "work_order_id" ORDER BY "created_at" DESC, "id" DESC) AS position
  FROM "field_dispatches"
  WHERE "status" NOT IN ('completed','cancelled','failed')
), cancelled AS (
  UPDATE "field_dispatches" AS dispatch
  SET "status" = 'cancelled', "cancelled_at" = CURRENT_TIMESTAMP, "updated_at" = CURRENT_TIMESTAMP
  FROM ranked
  WHERE dispatch."id" = ranked."id" AND ranked.position > 1
  RETURNING dispatch."tenant_id", dispatch."id", dispatch."work_order_id", ranked.previous_status
)
INSERT INTO "field_dispatch_events" ("tenant_id", "dispatch_id", "work_order_id", "event_type", "from_status", "to_status", "message")
SELECT "tenant_id", "id", "work_order_id", 'field_dispatch_cancelled', previous_status, 'cancelled',
  'Despacho anterior cancelado durante a migração para um despacho ativo por OS.'
FROM cancelled;

CREATE UNIQUE INDEX "field_dispatches_one_active_per_work_order"
  ON "field_dispatches"("tenant_id","work_order_id")
  WHERE "status" NOT IN ('completed','cancelled','failed');
COMMIT;

-- Rollback: DROP INDEX "field_dispatches_one_active_per_work_order";
-- Os cancelamentos e eventos registrados permanecem no histórico.
