-- B-LEG-M06-04 — Resultado do certame e congelamento no arremate
-- Autor: dev-m0604a-cl-1922
-- Aditiva, sem DROP nem RENAME. BEGIN/COMMIT explícito (D-MIGRACAO-COM-TRANSACAO-EXPLICITA).

BEGIN;

-- ── auction_attempts: colunas do resultado por lote ─────────────────────────────────────────────
ALTER TABLE "auction_attempts"
  ADD COLUMN "lot_number"           TEXT,
  ADD COLUMN "origin"               TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "external_ref"         TEXT,
  ADD COLUMN "debt_snapshot_amount" NUMERIC(12,2),
  ADD COLUMN "debt_snapshot_at"     TIMESTAMPTZ(6);

-- CHECK: snapshot não pode ser negativo
ALTER TABLE "auction_attempts"
  ADD CONSTRAINT "auction_attempts_debt_snapshot_nonnegative_ck"
    CHECK ("debt_snapshot_amount" IS NULL OR "debt_snapshot_amount" >= 0);

-- Índice parcial único para idempotência por referência externa
CREATE UNIQUE INDEX "auction_attempts_external_ref_idem_key"
  ON "auction_attempts"("tenant_id","process_id","external_ref")
  WHERE "external_ref" IS NOT NULL;

-- ── auction_lots: colunas de número de lote e retirada ─────────────────────────────────────────
ALTER TABLE "auction_lots"
  ADD COLUMN "lot_number"      TEXT,
  ADD COLUMN "withdrawn_at"    TIMESTAMPTZ(6),
  ADD COLUMN "withdraw_reason" TEXT,
  ADD COLUMN "withdrawn_by"    UUID;

-- Índice parcial único: um número de lote por evento (exceto retirados)
CREATE UNIQUE INDEX "auction_lots_event_lot_number_key"
  ON "auction_lots"("tenant_id","event_id","lot_number")
  WHERE "lot_number" IS NOT NULL AND "withdrawn_at" IS NULL;

-- ── auction_result_imports: rastreio de importações de arquivo ─────────────────────────────────
CREATE TABLE "auction_result_imports" (
  "id"            UUID     NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"     UUID     NOT NULL,
  "event_id"      UUID     NOT NULL,
  "file_sha256"   TEXT     NOT NULL,
  "file_name"     TEXT     NOT NULL,
  "row_count"     INTEGER  NOT NULL,
  "applied_count" INTEGER  NOT NULL DEFAULT 0,
  "replayed_count" INTEGER NOT NULL DEFAULT 0,
  "rejected_count" INTEGER NOT NULL DEFAULT 0,
  "status"        TEXT     NOT NULL DEFAULT 'PROCESSING',
  "created_by"    UUID,
  "created_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_result_imports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_result_imports_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_result_imports_tenant_id_event_id_fkey"
    FOREIGN KEY ("tenant_id","event_id") REFERENCES "auction_events"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_result_imports_row_count_ck" CHECK ("row_count" >= 0),
  CONSTRAINT "auction_result_imports_applied_count_ck" CHECK ("applied_count" >= 0),
  CONSTRAINT "auction_result_imports_replayed_count_ck" CHECK ("replayed_count" >= 0),
  CONSTRAINT "auction_result_imports_rejected_count_ck" CHECK ("rejected_count" >= 0),
  CONSTRAINT "auction_result_imports_counts_ck"
    CHECK ("applied_count" + "replayed_count" + "rejected_count" <= "row_count")
);

CREATE UNIQUE INDEX "auction_result_imports_tenant_id_id_key"
  ON "auction_result_imports"("tenant_id","id");

-- Idempotência de arquivo: um batch por (tenant, evento, sha256)
CREATE UNIQUE INDEX "auction_result_imports_file_idem_key"
  ON "auction_result_imports"("tenant_id","event_id","file_sha256");

-- @@index([tenant_id, event_id])
CREATE INDEX "auction_result_imports_tenant_id_event_id_idx"
  ON "auction_result_imports"("tenant_id","event_id");

-- RLS forçado (padrão da casa)
ALTER TABLE "auction_result_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_result_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "auction_result_imports"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- ── auction_result_import_rows: recibos por linha (R2-1886 §2.2) ─────────────────────────────
CREATE TABLE "auction_result_import_rows" (
  "id"            UUID     NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"     UUID     NOT NULL,
  "import_id"     UUID     NOT NULL,
  "row_number"    INTEGER  NOT NULL,
  "outcome"       TEXT,
  "external_ref"  TEXT,
  "process_id"    UUID,
  "attempt_id"    UUID,
  "status"        TEXT     NOT NULL DEFAULT 'PENDING',
  "error_code"    TEXT,
  "error_reason"  TEXT,
  "created_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "completed_at"  TIMESTAMPTZ(6),
  CONSTRAINT "auction_result_import_rows_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_result_import_rows_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "auction_result_import_rows_tenant_id_import_id_fkey"
    FOREIGN KEY ("tenant_id","import_id") REFERENCES "auction_result_imports"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "auction_result_import_rows_tenant_id_id_key"
  ON "auction_result_import_rows"("tenant_id","id");

CREATE UNIQUE INDEX "auction_result_import_rows_row_key"
  ON "auction_result_import_rows"("tenant_id","import_id","row_number");

-- @@index([tenant_id, import_id])
CREATE INDEX "auction_result_import_rows_tenant_id_import_id_idx"
  ON "auction_result_import_rows"("tenant_id","import_id");

-- RLS forçado
ALTER TABLE "auction_result_import_rows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_result_import_rows" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "auction_result_import_rows"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
