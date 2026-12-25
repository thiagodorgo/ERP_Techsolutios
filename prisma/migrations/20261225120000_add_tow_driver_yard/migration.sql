-- B-CADASTROS-COMPLETOS (F7) — o guincheiro ganha pátio de lotação próprio.
-- Só acrescenta: uma coluna vazia, a chave para o pátio da mesma organização e o índice da leitura por pátio.
-- Guincheiro antigo mantém NULL (lotação desconhecida); cadastro novo passa a exigir o pátio.
-- Volta (mesma transação):
--   DROP INDEX "tow_drivers_tenant_id_yard_id_idx";
--   ALTER TABLE "tow_drivers" DROP CONSTRAINT "tow_drivers_tenant_id_yard_id_fkey";
--   ALTER TABLE "tow_drivers" DROP COLUMN "yard_id";
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "tow_drivers" ADD COLUMN "yard_id" UUID;
ALTER TABLE "tow_drivers" ADD CONSTRAINT "tow_drivers_tenant_id_yard_id_fkey"
  FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "tow_drivers_tenant_id_yard_id_idx" ON "tow_drivers" ("tenant_id", "yard_id");
COMMIT;