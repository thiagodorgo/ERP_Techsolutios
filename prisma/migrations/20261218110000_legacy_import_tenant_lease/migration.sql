-- B-GRV-IDEMPOTENCIA D1 — lease tenant-scoped da importação: no máximo UMA carga em execução por
-- organização. `tenant_id` é a PK física (um registro por org); a FK composta prende a lease ao lote
-- vigente. Os tempos vêm de clock_timestamp() do banco (relógio da transação, não do nó); owner_token
-- nunca é devolvido em payload público. Rollback manual (destrutivo, nunca automático): DROP TABLE
-- legacy_import_tenant_leases, somente sem carga em andamento.

BEGIN;

CREATE TABLE "legacy_import_tenant_leases" (
    "tenant_id" UUID NOT NULL,
    "import_batch_id" UUID NOT NULL,
    "owner_token" UUID NOT NULL,
    "generation" BIGINT NOT NULL,
    "acquired_at" TIMESTAMPTZ(6) NOT NULL,
    "heartbeat_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "legacy_import_tenant_leases_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "legacy_import_tenant_leases_generation_chk" CHECK ("generation" > 0),
    CONSTRAINT "legacy_import_tenant_leases_acquired_heartbeat_chk" CHECK ("acquired_at" <= "heartbeat_at"),
    CONSTRAINT "legacy_import_tenant_leases_heartbeat_expires_chk" CHECK ("heartbeat_at" < "expires_at")
);

CREATE UNIQUE INDEX "legacy_import_tenant_leases_tenant_batch_idx"
  ON "legacy_import_tenant_leases"("tenant_id", "import_batch_id");

ALTER TABLE "legacy_import_tenant_leases"
  ADD CONSTRAINT "legacy_import_tenant_leases_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "legacy_import_tenant_leases"
  ADD CONSTRAINT "legacy_import_tenant_leases_batch_fkey"
  FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_import_tenant_leases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_import_tenant_leases" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_import_tenant_leases_tenant_isolation" ON "legacy_import_tenant_leases"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;