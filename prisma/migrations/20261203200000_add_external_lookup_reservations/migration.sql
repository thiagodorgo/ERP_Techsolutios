-- B-LEG-M08-10 conserto t1-10 — estado da reserva de cota da consulta externa; somente aditivo.
-- A reserva (RESERVED) vira CONSUMED quando a consulta externa retorna, ou RELEASED quando o
-- provedor falha (a cota volta no dia CONGELADO da reserva). Append-only não se aplica aqui:
-- o histórico imutável continua em external_lookup_calls.
BEGIN;

CREATE TABLE "external_lookup_reservations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "usage_date" DATE NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'RESERVED',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "external_lookup_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_lookup_reservations_status_chk" CHECK ("status" IN ('RESERVED','CONSUMED','RELEASED'))
);

CREATE UNIQUE INDEX "external_lookup_reservations_tenant_id_id_key" ON "external_lookup_reservations"("tenant_id", "id");
CREATE INDEX "external_lookup_reservations_tenant_id_user_id_usage_date_idx" ON "external_lookup_reservations"("tenant_id", "user_id", "usage_date");

ALTER TABLE "external_lookup_reservations" ADD CONSTRAINT "external_lookup_reservations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "external_lookup_reservations" ADD CONSTRAINT "external_lookup_reservations_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "external_lookup_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_lookup_reservations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "external_lookup_reservations_tenant_isolation" ON "external_lookup_reservations" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;