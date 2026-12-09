-- B-LEG-M01-01a ? ProcessExit: ato imutavel de saida fisica para outro destino (a saida judicial entra na 01b).
-- Tabela NOVA e aditiva: "process_exits". ImpoundProcess ganha apenas "origin_process_id" (nullable) para
-- vincular a passagem anterior quando o destino e um patio da MESMA organizacao.
-- 1 ato final por processo (unique (tenant_id, process_id)); append-only (trigger BEFORE UPDATE OR DELETE).
-- exit_at = instante efetivo INFORMADO pelo operador; recorded_at = instante de SERVIDOR; created_at = relogio da linha.
-- Colunas judiciais nascem nullable (01b preenche). Enums app-validados; CHECKs estruturais (kind/destino,
-- forma judicial completa e saldo nao negativo). RLS ENABLE + FORCE + politica por organizacao; tenant_id 1o em todo indice.
-- Rollback: DROP TABLE "process_exits"; ALTER TABLE "impound_processes" DROP CONSTRAINT "impound_processes_tenant_id_origin_process_id_fkey", DROP COLUMN "origin_process_id";

BEGIN;

CREATE TABLE "process_exits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "destination_type" TEXT NOT NULL,
  "destination_ref" TEXT,
  "destination_label" TEXT NOT NULL,
  "destination_yard_id" UUID,
  "exit_at" TIMESTAMPTZ(6) NOT NULL,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL,
  "reason" TEXT,
  "court_case_number" TEXT,
  "court_name" TEXT,
  "officer_name" TEXT,
  "order_reference" TEXT,
  "debt_open_amount" NUMERIC(12, 2),
  "debt_snapshot" JSONB,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "process_exits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "process_exits_kind_ck" CHECK ("kind" IN ('OTHER_DESTINATION', 'JUDICIAL')),
  CONSTRAINT "process_exits_destination_type_ck" CHECK ("destination_type" IN ('AUTHORITY', 'SAME_TENANT_YARD', 'REPAIR', 'THEFT_REPORT', 'OTHER')),
  CONSTRAINT "process_exits_judicial_form_ck" CHECK ("kind" <> 'JUDICIAL' OR ("court_case_number" IS NOT NULL AND "court_name" IS NOT NULL AND "officer_name" IS NOT NULL AND "order_reference" IS NOT NULL)),
  CONSTRAINT "process_exits_debt_open_amount_nonnegative_ck" CHECK ("debt_open_amount" IS NULL OR "debt_open_amount" >= 0),
  CONSTRAINT "process_exits_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "process_exits_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "process_exits_tenant_id_destination_yard_id_fkey" FOREIGN KEY ("tenant_id", "destination_yard_id") REFERENCES "yards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "process_exits_tenant_id_id_key" ON "process_exits"("tenant_id", "id");
CREATE UNIQUE INDEX "process_exits_tenant_id_process_id_key" ON "process_exits"("tenant_id", "process_id");
CREATE INDEX "process_exits_tenant_id_kind_idx" ON "process_exits"("tenant_id", "kind");
CREATE INDEX "process_exits_tenant_id_destination_type_idx" ON "process_exits"("tenant_id", "destination_type");
CREATE INDEX "process_exits_tenant_id_exit_at_idx" ON "process_exits"("tenant_id", "exit_at");
CREATE INDEX "process_exits_tenant_id_destination_yard_id_idx" ON "process_exits"("tenant_id", "destination_yard_id");

CREATE OR REPLACE FUNCTION public."process_exits_block_mutation"() RETURNS trigger LANGUAGE plpgsql AS $process_exit_immut$ BEGIN RAISE EXCEPTION 'process_exits is append-only: % is forbidden. A process exit is a formal act and cannot be edited or removed.', TG_OP USING ERRCODE = 'restrict_violation'; END; $process_exit_immut$;

CREATE TRIGGER "process_exits_block_mutation"
  BEFORE UPDATE OR DELETE ON "process_exits"
  FOR EACH ROW EXECUTE FUNCTION public."process_exits_block_mutation"();

ALTER TABLE "process_exits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "process_exits" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "process_exits_tenant_isolation" ON "process_exits";
CREATE POLICY "process_exits_tenant_isolation" ON "process_exits"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "impound_processes" ADD COLUMN "origin_process_id" UUID;
ALTER TABLE "impound_processes" ADD CONSTRAINT "impound_processes_tenant_id_origin_process_id_fkey" FOREIGN KEY ("tenant_id", "origin_process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "impound_processes_tenant_id_origin_process_id_idx" ON "impound_processes"("tenant_id", "origin_process_id");

COMMIT;
