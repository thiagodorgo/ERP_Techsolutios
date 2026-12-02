-- B-LEG-M01-09 — obrigação de reapresentação após liberação definitiva para reparo.
-- A baixa encerra somente a obrigação; exclusão é anulação lógica e nunca DELETE.
-- Rollback manual: DROP TABLE IF EXISTS "impound_presentations";

BEGIN;

CREATE TABLE "impound_presentations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "process_id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "presented_at" TIMESTAMPTZ(6),
    "presented_by" UUID,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "void_reason" TEXT,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "impound_presentations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "impound_presentations_presented_chk" CHECK (("presented_at" IS NULL) = ("presented_by" IS NULL)),
    CONSTRAINT "impound_presentations_void_chk" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL)),
    CONSTRAINT "impound_presentations_void_reason_chk" CHECK ("void_reason" IS NULL OR char_length("void_reason") BETWEEN 1 AND 500),
    CONSTRAINT "impound_presentations_terminal_chk" CHECK (NOT ("presented_at" IS NOT NULL AND "voided_at" IS NOT NULL))
);

CREATE UNIQUE INDEX "impound_presentations_tenant_id_id_key"
  ON "impound_presentations"("tenant_id", "id");
CREATE UNIQUE INDEX "impound_presentations_tenant_id_release_id_key"
  ON "impound_presentations"("tenant_id", "release_id");
CREATE INDEX "impound_presentations_tenant_id_process_id_due_at_idx"
  ON "impound_presentations"("tenant_id", "process_id", "due_at");
CREATE INDEX "impound_presentations_tenant_id_due_at_presented_at_voided_at_idx"
  ON "impound_presentations"("tenant_id", "due_at", "presented_at", "voided_at");

ALTER TABLE "impound_presentations"
  ADD CONSTRAINT "impound_presentations_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_presentations"
  ADD CONSTRAINT "impound_presentations_tenant_id_process_id_fkey"
  FOREIGN KEY ("tenant_id", "process_id") REFERENCES "impound_processes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "impound_presentations"
  ADD CONSTRAINT "impound_presentations_tenant_id_release_id_fkey"
  FOREIGN KEY ("tenant_id", "release_id") REFERENCES "impound_releases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "impound_presentations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_presentations" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "impound_presentations_tenant_isolation" ON "impound_presentations";
CREATE POLICY "impound_presentations_tenant_isolation" ON "impound_presentations"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
