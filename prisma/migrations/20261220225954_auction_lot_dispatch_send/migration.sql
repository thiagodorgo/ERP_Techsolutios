-- B-GRV-LEILAO-ENVIO-SEGURO (G1) — envio seguro do lote ao leiloeiro. Migração aditiva sobre as tabelas F1
-- (`auction_lot_dispatches`, `_attempts`, `_tokens` de 20261216000000): 3 CHECK de status/kind, 2 colunas de artefato e
-- 3 de confirmação no despacho, 3 colunas de envio na tentativa, 1 índice único (tenant, dispatch, attempt_no), e no token
-- `attempt_id` (FK composta para a tentativa) + `download_count` + `expires_at` NOT NULL. As três tabelas nascem vazias na
-- F1 — nenhum produtor escreve antes deste bloco —, logo ADD COLUMN NOT NULL / SET NOT NULL / ADD CONSTRAINT valem à
-- risca sem varredura. Transacional (D-MIGRACAO-COM-TRANSACAO-EXPLICITA); o drill é
-- tests/auction-lot-dispatch-send-migration-drill-db.test.ts. Sem GRANT (ALTER DEFAULT PRIVILEGES cobre as tabelas F1).
BEGIN;

-- ===== auction_lot_dispatches (despacho): artefato + confirmação + status =====
ALTER TABLE "auction_lot_dispatches" ADD COLUMN "subject" TEXT;
ALTER TABLE "auction_lot_dispatches" ADD COLUMN "artifact_ref" TEXT;
ALTER TABLE "auction_lot_dispatches" ADD COLUMN "artifact_sha256" TEXT;
ALTER TABLE "auction_lot_dispatches" ADD COLUMN "artifact_bytes" BIGINT;
ALTER TABLE "auction_lot_dispatches" ADD COLUMN "ready_at" TIMESTAMPTZ(6);
ALTER TABLE "auction_lot_dispatches" ADD COLUMN "confirmed_at" TIMESTAMPTZ(6);
ALTER TABLE "auction_lot_dispatches" ADD COLUMN "confirmed_ip_prefix" TEXT;
ALTER TABLE "auction_lot_dispatches" ADD CONSTRAINT "auction_lot_dispatches_status_check" CHECK ("status" IN ('PREPARING','READY','SENDING','SENT','CONFIRMED','FAILED'));

-- ===== auction_lot_dispatch_attempts (tentativa): envio + status + 1 tentativa por número =====
ALTER TABLE "auction_lot_dispatch_attempts" ADD COLUMN "sender_email" TEXT;
ALTER TABLE "auction_lot_dispatch_attempts" ADD COLUMN "cc_emails" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "auction_lot_dispatch_attempts" ADD COLUMN "subject" TEXT;
ALTER TABLE "auction_lot_dispatch_attempts" ADD CONSTRAINT "auction_lot_dispatch_attempts_status_check" CHECK ("status" IN ('PENDING','SENT','FAILED'));
CREATE UNIQUE INDEX "auction_lot_dispatch_attempts_tenant_dispatch_attempt_key" ON "auction_lot_dispatch_attempts"("tenant_id", "dispatch_id", "attempt_no");

-- ===== auction_lot_dispatch_tokens (link de download/confirmação): vínculo com a tentativa =====
ALTER TABLE "auction_lot_dispatch_tokens" ADD COLUMN "attempt_id" UUID NOT NULL;
ALTER TABLE "auction_lot_dispatch_tokens" ADD COLUMN "download_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "auction_lot_dispatch_tokens" ADD CONSTRAINT "auction_lot_dispatch_tokens_kind_check" CHECK ("kind" IN ('DOWNLOAD','CONFIRM'));
ALTER TABLE "auction_lot_dispatch_tokens" ADD CONSTRAINT "auction_lot_dispatch_tokens_tenant_id_attempt_id_fkey" FOREIGN KEY ("tenant_id","attempt_id") REFERENCES "auction_lot_dispatch_attempts"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_lot_dispatch_tokens" ALTER COLUMN "expires_at" SET NOT NULL;
CREATE INDEX "auction_lot_dispatch_tokens_tenant_id_attempt_id_idx" ON "auction_lot_dispatch_tokens"("tenant_id","attempt_id");
COMMIT;

-- down (só no drill; em ambiente real, reverter o PR basta: as três tabelas continuam vazias). O runbook desfaz as 19
-- sentenças na ordem inversa, sem CASCADE: primeiro caem o índice e a NOT NULL do token, depois a FK composta e os
-- objetos de baixo para cima.
--   DROP INDEX "auction_lot_dispatch_tokens_tenant_id_attempt_id_idx";
--   ALTER TABLE "auction_lot_dispatch_tokens" ALTER COLUMN "expires_at" DROP NOT NULL;
--   ALTER TABLE "auction_lot_dispatch_tokens" DROP CONSTRAINT "auction_lot_dispatch_tokens_tenant_id_attempt_id_fkey";
--   ALTER TABLE "auction_lot_dispatch_tokens" DROP CONSTRAINT "auction_lot_dispatch_tokens_kind_check";
--   ALTER TABLE "auction_lot_dispatch_tokens" DROP COLUMN "download_count";
--   ALTER TABLE "auction_lot_dispatch_tokens" DROP COLUMN "attempt_id";
--   DROP INDEX "auction_lot_dispatch_attempts_tenant_dispatch_attempt_key";
--   ALTER TABLE "auction_lot_dispatch_attempts" DROP CONSTRAINT "auction_lot_dispatch_attempts_status_check";
--   ALTER TABLE "auction_lot_dispatch_attempts" DROP COLUMN "subject";
--   ALTER TABLE "auction_lot_dispatch_attempts" DROP COLUMN "cc_emails";
--   ALTER TABLE "auction_lot_dispatch_attempts" DROP COLUMN "sender_email";
--   ALTER TABLE "auction_lot_dispatches" DROP CONSTRAINT "auction_lot_dispatches_status_check";
--   ALTER TABLE "auction_lot_dispatches" DROP COLUMN "confirmed_ip_prefix";
--   ALTER TABLE "auction_lot_dispatches" DROP COLUMN "confirmed_at";
--   ALTER TABLE "auction_lot_dispatches" DROP COLUMN "ready_at";
--   ALTER TABLE "auction_lot_dispatches" DROP COLUMN "artifact_bytes";
--   ALTER TABLE "auction_lot_dispatches" DROP COLUMN "artifact_sha256";
--   ALTER TABLE "auction_lot_dispatches" DROP COLUMN "artifact_ref";
--   ALTER TABLE "auction_lot_dispatches" DROP COLUMN "subject";