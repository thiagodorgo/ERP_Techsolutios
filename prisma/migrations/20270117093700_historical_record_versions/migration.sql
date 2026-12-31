-- B-CONCILIACAO-MIGRADOR · D-DONO-2812-CONCILIACAO-MIGRADOR-RECIBO.
-- Versões anteriores das linhas de origem do sistema antigo. A recarga troca o conteúdo vigente; o que estava lá fica
-- aqui (conteúdo, resumo e lote) e nunca é alterado nem apagado. `seq` ordena sem depender de relógio.
-- `evidence_version_seen` = até que versão a pessoa já considerou ao registrar a conferência. Nulo = nenhuma.
BEGIN;

CREATE TABLE "historical_record_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "historical_record_id" UUID NOT NULL,
  "seq" BIGSERIAL NOT NULL,
  "payload" JSONB NOT NULL,
  "payload_schema_version" TEXT NOT NULL,
  "integrity_sha256" TEXT NOT NULL,
  "import_batch_id" UUID,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "historical_record_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "historical_record_versions_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "historical_record_versions_record_fkey"
    FOREIGN KEY ("tenant_id", "historical_record_id") REFERENCES "historical_records"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "historical_record_versions_batch_fkey"
    FOREIGN KEY ("tenant_id", "import_batch_id") REFERENCES "legacy_import_batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "historical_record_versions_hash_check" CHECK ("integrity_sha256" ~ '^[a-f0-9]{64}$')
);

CREATE UNIQUE INDEX "historical_record_versions_tenant_id_id_key" ON "historical_record_versions" ("tenant_id", "id");
CREATE UNIQUE INDEX "historical_record_versions_record_seq_key"
  ON "historical_record_versions" ("tenant_id", "historical_record_id", "seq");

CREATE FUNCTION "historical_record_versions_guard_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'historical_record_version_immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "historical_record_versions_history_trigger"
BEFORE UPDATE OR DELETE ON "historical_record_versions"
FOR EACH ROW EXECUTE FUNCTION "historical_record_versions_guard_history"();

ALTER TABLE "historical_record_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "historical_record_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "historical_record_versions_tenant_isolation" ON "historical_record_versions"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "legacy_billed_period_checks" ADD COLUMN "evidence_version_seen" BIGINT;

COMMIT;

-- ROLLBACK (volta escrita): apaga as versões guardadas; só vale antes de a primeira recarga entrar em uso.
-- BEGIN;
-- ALTER TABLE "legacy_billed_period_checks" DROP COLUMN IF EXISTS "evidence_version_seen";
-- DROP TABLE IF EXISTS "historical_record_versions";
-- DROP FUNCTION IF EXISTS "historical_record_versions_guard_history"();
-- COMMIT;
