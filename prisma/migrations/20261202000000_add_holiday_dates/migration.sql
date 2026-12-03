-- B-LEG-M12-02 (M12 §"Feriados") — tabela "holiday_dates": calendário de feriados com recorrência
-- DD/MM (month/day) e materialização por ano. tenant_id NULL = catálogo global (feriado nacional,
-- escrito pelo importador M14); tenant_id preenchido = feriado municipal da organização. RLS no padrão
-- de `roles` (global legível por todos + próprio gravável pela organização). Aditivo.
--
-- Unicidade por índices PARCIAIS (o Prisma não declara índice parcial): um feriado por (tenant_id,
-- month, day) na organização e um por (month, day) no catálogo global.
--
-- Rollback:
--   DROP TABLE IF EXISTS "holiday_dates" CASCADE;

BEGIN;

CREATE TABLE "holiday_dates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID,
  "month" INTEGER NOT NULL,
  "day" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "holiday_dates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "holiday_dates_tenant_id_id_key" ON "holiday_dates"("tenant_id", "id");
CREATE INDEX "holiday_dates_tenant_id_month_day_idx" ON "holiday_dates"("tenant_id", "month", "day");
CREATE INDEX "holiday_dates_tenant_id_scope_idx" ON "holiday_dates"("tenant_id", "scope");
CREATE INDEX "holiday_dates_tenant_id_is_active_idx" ON "holiday_dates"("tenant_id", "is_active");

CREATE UNIQUE INDEX "holiday_dates_tenant_month_day_key" ON "holiday_dates"("tenant_id", "month", "day") WHERE "tenant_id" IS NOT NULL;
CREATE UNIQUE INDEX "holiday_dates_global_month_day_key" ON "holiday_dates"("month", "day") WHERE "tenant_id" IS NULL;

ALTER TABLE "holiday_dates"
  ADD CONSTRAINT "holiday_dates_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "holiday_dates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "holiday_dates" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "holiday_dates_tenant_isolation" ON "holiday_dates";
CREATE POLICY "holiday_dates_tenant_isolation" ON "holiday_dates"
  USING ("tenant_id" IS NULL OR "tenant_id"::text = current_setting('app.current_tenant_id', true))
  WITH CHECK ("tenant_id" IS NULL OR "tenant_id"::text = current_setting('app.current_tenant_id', true));

COMMIT;