-- B-PATIO-FILIAL-OBRIGATORIA F2 — vinculação persistente organização → filial única da carga do sistema antigo.
-- Aditiva. O preenchimento usa a filial que já está gravada no acervo e nos processos carregados; duas filiais na
-- mesma organização abortam tudo (a migração não escolhe nem reescreve dado).
-- Rollback (manual):
--   BEGIN; DROP TABLE "legacy_import_tenant_branch_bindings"; COMMIT;
BEGIN;

CREATE TABLE "legacy_import_tenant_branch_bindings" (
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legacy_import_tenant_branch_bindings_pkey" PRIMARY KEY ("tenant_id")
);

ALTER TABLE "legacy_import_tenant_branch_bindings"
  ADD CONSTRAINT "legacy_import_tenant_branch_bindings_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_import_tenant_branch_bindings"
  ADD CONSTRAINT "legacy_import_tenant_branch_bindings_tenant_id_branch_id_fkey"
  FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "legacy_import_tenant_branch_bindings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "legacy_import_tenant_branch_bindings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "legacy_import_tenant_branch_bindings_tenant_isolation" ON "legacy_import_tenant_branch_bindings"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- Detector: `row_security=off` não concede bypass; para papel sem bypass a leitura é RECUSADA em vez de voltar vazia.
SET LOCAL row_security = off;

DO $$
DECLARE
  v_global boolean := true;
  v_tenant uuid;
  v_targets uuid[];
  v_visited bigint := 0;
BEGIN
  BEGIN
    PERFORM 1 FROM historical_records, impound_processes, legacy_record_maps LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN
    v_global := false;
  END;

  -- Sem visibilidade global, percorre organização por organização sob a política (`tenants` não tem RLS).
  IF NOT v_global THEN
    SET LOCAL row_security = on;
  END IF;

  FOR v_tenant IN SELECT id FROM tenants ORDER BY id LOOP
    IF NOT v_global THEN
      PERFORM set_config('app.current_tenant_id', v_tenant::text, true);
    END IF;

    SELECT array_agg(DISTINCT found.branch_id) INTO v_targets
      FROM (
        SELECT hr.branch_id
          FROM historical_records AS hr
         WHERE hr.tenant_id = v_tenant AND hr.branch_id IS NOT NULL AND hr.import_batch_id IS NOT NULL
        UNION ALL
        SELECT ip.branch_id
          FROM legacy_record_maps AS m
          JOIN impound_processes AS ip ON ip.tenant_id = m.tenant_id AND ip.id = m.target_id
         WHERE m.tenant_id = v_tenant AND m.source_table = 'veiculos' AND m.target_model = 'ImpoundProcess'
           AND ip.branch_id IS NOT NULL
      ) AS found;

    IF cardinality(v_targets) > 1 THEN
      RAISE EXCEPTION 'legacy_import_branch_binding_multiple_historical_targets';
    END IF;
    IF cardinality(v_targets) = 1 THEN
      INSERT INTO legacy_import_tenant_branch_bindings (tenant_id, branch_id) VALUES (v_tenant, v_targets[1]);
    END IF;
    v_visited := v_visited + 1;
  END LOOP;

  IF v_visited <> (SELECT count(*) FROM tenants) THEN
    RAISE EXCEPTION 'legacy_import_branch_binding_incomplete_backfill';
  END IF;
  IF NOT v_global THEN
    PERFORM set_config('app.current_tenant_id', '', true);
  END IF;
END $$;

COMMIT;
