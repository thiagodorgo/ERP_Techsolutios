-- B-LEG-M06-09 (F1) — dados/permissão do envio de lote ao leiloeiro.
-- Aditiva, sem DROP nem RENAME. BEGIN/COMMIT explícito (D-MIGRACAO-COM-TRANSACAO-EXPLICITA).
-- A identidade `auction:send_lot` nasce catalog-only (E5): existe em `permissions` mas SEM grão por papel
-- (born-blocked até Q10). A coluna `email` do leiloeiro é o contato congelado do destinatário.

BEGIN;

-- ── official_auctioneers: contato congelado do destinatário ─────────────────────────────
ALTER TABLE "official_auctioneers"
  ADD COLUMN "email" TEXT;

-- ── auction_lot_dispatches: cabeçalho do dispatch tenant-first ──────────────────────────
CREATE TABLE "auction_lot_dispatches" (
  "id"              UUID     NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"       UUID     NOT NULL,
  "branch_id"       UUID,
  "event_id"        UUID     NOT NULL,
  "auctioneer_id"   UUID     NOT NULL,
  "recipient_email" TEXT     NOT NULL,
  "sender_email"    TEXT,
  "status"          TEXT     NOT NULL DEFAULT 'PREPARING',
  "version"         INTEGER  NOT NULL DEFAULT 1,
  "created_by"      UUID     NOT NULL,
  "updated_by"      UUID     NOT NULL,
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_lot_dispatches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_lot_dispatches_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatches_tenant_id_event_id_fkey"
    FOREIGN KEY ("tenant_id","event_id") REFERENCES "auction_events"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatches_tenant_id_auctioneer_id_fkey"
    FOREIGN KEY ("tenant_id","auctioneer_id") REFERENCES "official_auctioneers"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_lot_dispatches_tenant_id_id_key"
  ON "auction_lot_dispatches"("tenant_id","id");

CREATE INDEX "auction_lot_dispatches_tenant_id_event_id_idx"
  ON "auction_lot_dispatches"("tenant_id","event_id");

ALTER TABLE "auction_lot_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_lot_dispatches" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "auction_lot_dispatches"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- ── auction_lot_dispatch_items: snapshot congelado, uma linha por lote ativo ────────────
CREATE TABLE "auction_lot_dispatch_items" (
  "id"          UUID     NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"   UUID     NOT NULL,
  "dispatch_id" UUID     NOT NULL,
  "lot_id"      UUID     NOT NULL,
  "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_lot_dispatch_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_lot_dispatch_items_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatch_items_tenant_id_dispatch_id_fkey"
    FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "auction_lot_dispatches"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatch_items_tenant_id_lot_id_fkey"
    FOREIGN KEY ("tenant_id","lot_id") REFERENCES "auction_lots"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_lot_dispatch_items_tenant_id_id_key"
  ON "auction_lot_dispatch_items"("tenant_id","id");

CREATE INDEX "auction_lot_dispatch_items_tenant_id_dispatch_id_idx"
  ON "auction_lot_dispatch_items"("tenant_id","dispatch_id");

ALTER TABLE "auction_lot_dispatch_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_lot_dispatch_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "auction_lot_dispatch_items"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- ── auction_lot_dispatch_attempts: tentativas de envio (histórico; F2+ preenche) ────────
CREATE TABLE "auction_lot_dispatch_attempts" (
  "id"           UUID     NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"    UUID     NOT NULL,
  "dispatch_id"  UUID     NOT NULL,
  "attempt_no"   INTEGER  NOT NULL DEFAULT 1,
  "status"       TEXT     NOT NULL DEFAULT 'PENDING',
  "message_id"   TEXT,
  "error_code"   TEXT,
  "error_reason" TEXT,
  "started_at"   TIMESTAMPTZ(6),
  "completed_at" TIMESTAMPTZ(6),
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_lot_dispatch_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_lot_dispatch_attempts_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatch_attempts_tenant_id_dispatch_id_fkey"
    FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "auction_lot_dispatches"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_lot_dispatch_attempts_tenant_id_id_key"
  ON "auction_lot_dispatch_attempts"("tenant_id","id");

CREATE INDEX "auction_lot_dispatch_attempts_tenant_id_dispatch_id_idx"
  ON "auction_lot_dispatch_attempts"("tenant_id","dispatch_id");

ALTER TABLE "auction_lot_dispatch_attempts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_lot_dispatch_attempts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "auction_lot_dispatch_attempts"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- ── auction_lot_dispatch_tokens: links temporários (download/confirmação; só hash) ──────
CREATE TABLE "auction_lot_dispatch_tokens" (
  "id"          UUID     NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"   UUID     NOT NULL,
  "dispatch_id" UUID     NOT NULL,
  "kind"        TEXT     NOT NULL,
  "token_hash"  TEXT     NOT NULL,
  "expires_at"  TIMESTAMPTZ(6),
  "used_at"     TIMESTAMPTZ(6),
  "revoked_at"  TIMESTAMPTZ(6),
  "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_lot_dispatch_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_lot_dispatch_tokens_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatch_tokens_tenant_id_dispatch_id_fkey"
    FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "auction_lot_dispatches"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_lot_dispatch_tokens_tenant_id_id_key"
  ON "auction_lot_dispatch_tokens"("tenant_id","id");

CREATE INDEX "auction_lot_dispatch_tokens_tenant_id_dispatch_id_idx"
  ON "auction_lot_dispatch_tokens"("tenant_id","dispatch_id");

ALTER TABLE "auction_lot_dispatch_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_lot_dispatch_tokens" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "auction_lot_dispatch_tokens"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- ── auction_lot_dispatch_outboxes: outbox da criação (atomicidade com o cabeçalho) ──────
CREATE TABLE "auction_lot_dispatch_outboxes" (
  "id"              UUID     NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"       UUID     NOT NULL,
  "dispatch_id"     UUID     NOT NULL,
  "idempotency_key" TEXT     NOT NULL,
  "event_type"      TEXT     NOT NULL,
  "payload"         JSONB,
  "status"          TEXT     NOT NULL DEFAULT 'PENDING',
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_lot_dispatch_outboxes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_lot_dispatch_outboxes_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatch_outboxes_tenant_id_dispatch_id_fkey"
    FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "auction_lot_dispatches"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_lot_dispatch_outboxes_idempotency_key_key"
    UNIQUE ("idempotency_key")
);

CREATE UNIQUE INDEX "auction_lot_dispatch_outboxes_tenant_id_id_key"
  ON "auction_lot_dispatch_outboxes"("tenant_id","id");

CREATE INDEX "auction_lot_dispatch_outboxes_tenant_id_dispatch_id_idx"
  ON "auction_lot_dispatch_outboxes"("tenant_id","dispatch_id");

ALTER TABLE "auction_lot_dispatch_outboxes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_lot_dispatch_outboxes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "auction_lot_dispatch_outboxes"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- ── Identidade `auction:send_lot` (catalog-only, born-blocked até Q10) ──────────────────
INSERT INTO permissions (key, description)
VALUES
  ('auction:send_lot', 'Autorizar o preparo e o envio do lote de um leilão ao leiloeiro (nasce bloqueada até Q10).')
ON CONFLICT (key) DO NOTHING;

COMMIT;