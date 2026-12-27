BEGIN;
ALTER TABLE "maintenance_orders"
  ADD COLUMN "workshop_status" TEXT NOT NULL DEFAULT 'scheduled',
  ADD COLUMN "vehicle_stopped_at" TIMESTAMPTZ,
  ADD COLUMN "vehicle_restored_at" TIMESTAMPTZ;
ALTER TABLE "maintenance_orders" ADD CONSTRAINT "maintenance_orders_workshop_status_check"
  CHECK ("workshop_status" IN ('scheduled', 'confirmed', 'in_service', 'done', 'canceled'));
ALTER TABLE "maintenance_orders" ADD CONSTRAINT "maintenance_orders_workshop_active_check"
  CHECK ("is_active" OR "workshop_status" NOT IN ('confirmed', 'in_service'));
CREATE UNIQUE INDEX "maintenance_orders_active_workshop_vehicle_key"
  ON "maintenance_orders" ("tenant_id", "vehicle_id")
  WHERE "is_active" AND "workshop_status" IN ('confirmed', 'in_service');
INSERT INTO permissions (key, description)
VALUES ('maintenance_orders:workshop', 'Confirmar e acompanhar agendamento em oficina; nasce bloqueada.')
ON CONFLICT (key) DO NOTHING;
COMMIT;
