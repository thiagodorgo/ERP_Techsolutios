-- B-APP-PONTA-A-PONTA FP-5a — quem concluiu a OS, gravado no mesmo UPDATE do completed_at. O processo de custódia lê a
-- entrega pelo vínculo que já existe (service_order_id): nada é copiado para impound_processes.
-- Aditiva. OS concluída antes desta coluna fica com NULL ("não registrado"); nenhuma linha é alterada.
BEGIN;

ALTER TABLE "work_orders" ADD COLUMN "completed_by" UUID;

ALTER TABLE "work_orders"
  ADD CONSTRAINT "work_orders_tenant_id_completed_by_fkey"
  FOREIGN KEY ("tenant_id", "completed_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;

-- rollback: BEGIN;
-- rollback: ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_tenant_id_completed_by_fkey", DROP COLUMN "completed_by";
-- rollback: COMMIT;
