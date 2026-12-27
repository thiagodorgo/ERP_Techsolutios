BEGIN;
DO $$
DECLARE violating bigint;
BEGIN
  SELECT COUNT(*) INTO violating FROM (
    SELECT 1 FROM "field_dispatches"
    WHERE "status" NOT IN ('completed','cancelled','failed')
    GROUP BY "tenant_id","work_order_id"
    HAVING COUNT(*) > 1
  ) d;
  IF violating > 0 THEN
    RAISE EXCEPTION 'field_dispatches: % OS com mais de um despacho ativo; sanear antes de criar o indice', violating;
  END IF;
END $$;
CREATE UNIQUE INDEX "field_dispatches_one_active_per_work_order"
  ON "field_dispatches"("tenant_id","work_order_id")
  WHERE "status" NOT IN ('completed','cancelled','failed');
COMMIT;

-- Rollback: DROP INDEX "field_dispatches_one_active_per_work_order";
