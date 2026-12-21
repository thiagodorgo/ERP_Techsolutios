-- B-LEG-M09-04b-1 — fila de chamados de remoção vinculada a pátio: estado RECEIVED e pátio na abertura.
-- Em "authority_removal_requests":
--   (1) WIDENING ADITIVO do CHECK de estado para 4 estados (+ 'RECEIVED') — não-destrutivo (só ACEITA MAIS);
--   (2) colunas NOVAS received_at (TIMESTAMPTZ(6), nula) e received_by (UUID, nulo) + FK composta
--       users(tenant_id, id) RESTRICT — o quantum do recebimento atômico OPEN→RECEIVED (who + when);
--   (3) coluna NOVA yard_id (UUID, nulo) + FK composta yards(tenant_id, id) RESTRICT — E4-1: pátio escolhido na
--       ABERTURA do chamado; NULL = sem pátio (recurso sem dimensão → só ORGANIZATION);
--   (4) índices tenant-first (tenant_id, status, requested_at) e (tenant_id, yard_id).
-- NENHUM INSERT de permissão/role_permissions; NENHUMA concessão. Todas as colunas novas são NULL-able: linhas
-- existentes ficam intactas e as FKs valem imediatamente (NULL satisfaz qualquer FK).
--
-- E5-3/E6 (UNIÃO — BINDING): a AUTORIZAÇÃO por pátio — (r.yard_id = ANY($yards) OR ip.yard_id = ANY($yards)) —
-- vive na camada de aplicação; o banco guarda apenas o pátio escolhido no próprio chamado (r.yard_id). NUNCA
-- COALESCE(r.yard_id, ip.yard_id) em predicado de autorização (só em apresentação do DTO).
--
-- Rollback (runbook — ordem inversa, NÃO executar):
--   DROP INDEX IF EXISTS "authority_removal_requests_tenant_id_yard_id_idx";
--   DROP INDEX IF EXISTS "authority_removal_requests_tenant_id_status_requested_at_idx";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_tenant_id_yard_id_fkey";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_tenant_id_received_by_fkey";
--   ALTER TABLE "authority_removal_requests" DROP COLUMN IF EXISTS "yard_id";
--   ALTER TABLE "authority_removal_requests" DROP COLUMN IF EXISTS "received_by";
--   ALTER TABLE "authority_removal_requests" DROP COLUMN IF EXISTS "received_at";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_received_requires_status_chk";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_received_pair_chk";
--   ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_status_chk";
--   ALTER TABLE "authority_removal_requests" ADD CONSTRAINT "authority_removal_requests_status_chk"
--     CHECK ("status" IN ('OPEN', 'DISPATCHED', 'CANCELLED'));

BEGIN;

-- (1) WIDENING ADITIVO do CHECK de estado — só ACEITA MAIS, jamais reprova linha existente.
ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_status_chk";
ALTER TABLE "authority_removal_requests"
  ADD CONSTRAINT "authority_removal_requests_status_chk"
  CHECK ("status" IN ('OPEN', 'RECEIVED', 'DISPATCHED', 'CANCELLED'));

-- (2) quantum do recebimento atômico (OPEN→RECEIVED): quem + quando.
ALTER TABLE "authority_removal_requests"
  ADD COLUMN IF NOT EXISTS "received_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "received_by" UUID;

-- Par entrevidos/requisito: o par (received_at, received_by) é escrito/desfeito junto, e RECEIVED exige quando.
ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_received_pair_chk";
ALTER TABLE "authority_removal_requests"
  ADD CONSTRAINT "authority_removal_requests_received_pair_chk"
  CHECK (("received_at" IS NULL) = ("received_by" IS NULL));

ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_received_requires_status_chk";
ALTER TABLE "authority_removal_requests"
  ADD CONSTRAINT "authority_removal_requests_received_requires_status_chk"
  CHECK ("status" <> 'RECEIVED' OR "received_at" IS NOT NULL);

-- (3) pátio escolhido na abertura (E4-1); NULL = sem pátio → só ORGANIZATION.
ALTER TABLE "authority_removal_requests"
  ADD COLUMN IF NOT EXISTS "yard_id" UUID;

-- FKs compostas tenant-first RESTRICT (I9 — nada cascateia).
ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_tenant_id_received_by_fkey";
ALTER TABLE "authority_removal_requests"
  ADD CONSTRAINT "authority_removal_requests_tenant_id_received_by_fkey"
  FOREIGN KEY ("tenant_id", "received_by")
  REFERENCES "users"("tenant_id", "id")
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

ALTER TABLE "authority_removal_requests" DROP CONSTRAINT IF EXISTS "authority_removal_requests_tenant_id_yard_id_fkey";
ALTER TABLE "authority_removal_requests" ADD CONSTRAINT "authority_removal_requests_tenant_id_yard_id_fkey" FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Índices tenant-first (fila por estado+recência; varredura por pátio).
CREATE INDEX IF NOT EXISTS "authority_removal_requests_tenant_id_status_requested_at_idx"
  ON "authority_removal_requests"("tenant_id", "status", "requested_at");

CREATE INDEX IF NOT EXISTS "authority_removal_requests_tenant_id_yard_id_idx"
  ON "authority_removal_requests"("tenant_id", "yard_id");

COMMIT;
