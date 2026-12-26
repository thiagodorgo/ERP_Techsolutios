-- B-CADASTROS-COMPLETOS (F5) — a viatura ganha pátio de base.
-- Só acrescenta: uma coluna vazia, a chave para o pátio da mesma organização e o índice da leitura por pátio.
-- Viatura antiga mantém NULL (base desconhecida, vista por todos); cadastro novo passa a exigir o pátio.
-- Volta (mesma transação):
--   DROP INDEX "vehicles_tenant_id_base_yard_id_idx";
--   ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_tenant_id_base_yard_id_fkey";
--   ALTER TABLE "vehicles" DROP COLUMN "base_yard_id";
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "vehicles" ADD COLUMN "base_yard_id" UUID;
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tenant_id_base_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "base_yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "vehicles_tenant_id_base_yard_id_idx" ON "vehicles" ("tenant_id", "base_yard_id");
COMMIT;
