-- B-FROTA-INTERLIGADA F3 — histórico do pátio de base da viatura.
-- A conta do gasto nasce com o pátio que a viatura tinha NAQUELE dia; trocar a base depois não reescreve o passado.
-- O gatilho em "vehicles" registra toda porta que cria a viatura ou troca a base. A carga inicial vale desde a última
-- alteração conhecida da viatura: antes dela a base é desconhecida e o gasto fica sem pátio.
-- Volta (mesma transação):
--   DROP TRIGGER "vehicles_record_new_base_yard" ON "vehicles";
--   DROP TRIGGER "vehicles_record_base_yard_change" ON "vehicles";
--   DROP FUNCTION "vehicle_base_yard_history_record"();
--   DROP TABLE "vehicle_base_yard_history";
BEGIN;
SET LOCAL lock_timeout = '10s';
-- A carga precisa ver todas as organizações: papel que não alcança tudo aborta, em vez de carregar pela metade.
SET LOCAL row_security = off;
LOCK TABLE "vehicles" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "vehicle_base_yard_history" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "vehicle_id" UUID NOT NULL,
  "base_yard_id" UUID,
  "effective_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "vehicle_base_yard_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "vehicle_base_yard_history_tenant_id_vehicle_id_fkey" FOREIGN KEY ("tenant_id", "vehicle_id")
    REFERENCES "vehicles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "vehicle_base_yard_history_tenant_id_base_yard_id_fkey" FOREIGN KEY ("tenant_id", "base_yard_id")
    REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "vehicle_base_yard_history_tenant_id_vehicle_id_effective_at_idx"
  ON "vehicle_base_yard_history" ("tenant_id", "vehicle_id", "effective_at");
CREATE INDEX "vehicle_base_yard_history_tenant_id_base_yard_id_idx"
  ON "vehicle_base_yard_history" ("tenant_id", "base_yard_id");

INSERT INTO "vehicle_base_yard_history" ("tenant_id", "vehicle_id", "base_yard_id", "effective_at")
SELECT "tenant_id", "id", "base_yard_id", "updated_at" FROM "vehicles" WHERE "base_yard_id" IS NOT NULL;

ALTER TABLE "vehicle_base_yard_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vehicle_base_yard_history" FORCE ROW LEVEL SECURITY;
CREATE POLICY "vehicle_base_yard_history_tenant_isolation" ON "vehicle_base_yard_history"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- clock_timestamp: a troca que esperou a trava da linha vale depois da que a segurava, ainda que tenha começado antes.
CREATE FUNCTION "vehicle_base_yard_history_record"() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.vehicle_base_yard_history (tenant_id, vehicle_id, base_yard_id, effective_at)
  VALUES (NEW.tenant_id, NEW.id, NEW.base_yard_id, clock_timestamp());
  RETURN NULL;
END;
$$;

CREATE TRIGGER "vehicles_record_new_base_yard" AFTER INSERT ON "vehicles"
  FOR EACH ROW WHEN (NEW.base_yard_id IS NOT NULL) EXECUTE FUNCTION "vehicle_base_yard_history_record"();
CREATE TRIGGER "vehicles_record_base_yard_change" AFTER UPDATE ON "vehicles"
  FOR EACH ROW WHEN (OLD.base_yard_id IS DISTINCT FROM NEW.base_yard_id) EXECUTE FUNCTION "vehicle_base_yard_history_record"();

COMMIT;
