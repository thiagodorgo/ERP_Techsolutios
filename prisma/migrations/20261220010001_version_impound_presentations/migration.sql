-- B-RAP-REPARO-REAPRESENTACAO — prazo versionado e histórico append-only.
-- Rollback manual compatível: DROP TABLE impound_presentation_versions; ALTER TABLE impound_presentations DROP COLUMN version;
BEGIN;

ALTER TABLE "impound_presentations"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT "impound_presentations_version_positive_check" CHECK ("version" > 0);

CREATE TABLE "impound_presentation_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "presentation_id" UUID NOT NULL,
  "previous_due_at" TIMESTAMPTZ(6) NOT NULL,
  "due_at" TIMESTAMPTZ(6) NOT NULL,
  "reason" TEXT NOT NULL,
  "recorded_by" UUID NOT NULL,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "impound_presentation_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "impound_presentation_versions_reason_check" CHECK (char_length(btrim("reason")) BETWEEN 5 AND 500),
  CONSTRAINT "impound_presentation_versions_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "impound_presentation_versions_tenant_id_presentation_id_fkey"
    FOREIGN KEY ("tenant_id", "presentation_id") REFERENCES "impound_presentations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "impound_presentation_versions_tenant_presentation_recorded_idx"
  ON "impound_presentation_versions"("tenant_id", "presentation_id", "recorded_at", "id");

ALTER TABLE "impound_presentation_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impound_presentation_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "impound_presentation_versions_tenant_isolation" ON "impound_presentation_versions"
  USING ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant_id', true)::uuid);

CREATE FUNCTION "impound_presentation_versions_block_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'impound_presentation_versions is append-only: % is forbidden.', TG_OP
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "impound_presentation_versions_block_mutation"
  BEFORE UPDATE OR DELETE ON "impound_presentation_versions"
  FOR EACH ROW EXECUTE FUNCTION "impound_presentation_versions_block_mutation"();

COMMIT;
