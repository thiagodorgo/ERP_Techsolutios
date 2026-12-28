BEGIN;

CREATE TABLE "yard_provider_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "yard_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "connection_id" UUID NOT NULL,
  "assigned_by" UUID NOT NULL,
  "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "ended_by" UUID,
  "ended_at" TIMESTAMPTZ(6),
  "reason" TEXT,

  CONSTRAINT "yard_provider_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "yard_provider_assignments_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "yard_provider_assignments_yard_fkey"
    FOREIGN KEY ("tenant_id", "yard_id") REFERENCES "yards"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "yard_provider_assignments_connection_fkey"
    FOREIGN KEY ("tenant_id", "connection_id", "kind", "environment")
    REFERENCES "provider_connections"("tenant_id", "id", "kind", "environment")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "yard_provider_assignments_live_key"
  ON "yard_provider_assignments"("tenant_id", "yard_id", "kind", "environment")
  WHERE "ended_at" IS NULL;

ALTER TABLE "yard_provider_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "yard_provider_assignments" FORCE ROW LEVEL SECURITY;

CREATE POLICY "yard_provider_assignments_tenant_policy" ON "yard_provider_assignments"
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
