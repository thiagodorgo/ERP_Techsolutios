BEGIN;

CREATE TABLE "auction_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID,
  "name" TEXT NOT NULL,
  "auction_on" DATE NOT NULL,
  "edict_on" DATE,
  "classification" TEXT,
  "legacy_classification_label" TEXT,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "published_at" TIMESTAMPTZ(6),
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by" UUID,
  "cancelled_reason" TEXT,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "client_action_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_events_version_chk" CHECK ("version" >= 1),
  CONSTRAINT "auction_events_name_chk" CHECK (length("name") BETWEEN 1 AND 50),
  CONSTRAINT "auction_events_status_chk" CHECK ("status" IN ('DRAFT','PUBLISHED','CANCELLED'))
);

CREATE UNIQUE INDEX "auction_events_tenant_id_id_key" ON "auction_events"("tenant_id","id");
CREATE UNIQUE INDEX "auction_events_tenant_id_created_by_client_action_id_key" ON "auction_events"("tenant_id","created_by","client_action_id");
CREATE INDEX "auction_events_tenant_id_status_auction_on_idx" ON "auction_events"("tenant_id","status","auction_on");
CREATE INDEX "auction_events_tenant_id_branch_id_idx" ON "auction_events"("tenant_id","branch_id");
ALTER TABLE "auction_events" ADD CONSTRAINT "auction_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_events" ADD CONSTRAINT "auction_events_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "branches"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "auction_event_changes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "actor_id" UUID NOT NULL,
  "reason" TEXT,
  "before" JSONB,
  "after" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_event_changes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_event_changes_version_chk" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "auction_event_changes_tenant_id_id_key" ON "auction_event_changes"("tenant_id","id");
CREATE UNIQUE INDEX "auction_event_changes_tenant_id_event_id_version_key" ON "auction_event_changes"("tenant_id","event_id","version");
CREATE INDEX "auction_event_changes_tenant_id_event_id_created_at_idx" ON "auction_event_changes"("tenant_id","event_id","created_at");
ALTER TABLE "auction_event_changes" ADD CONSTRAINT "auction_event_changes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_event_changes" ADD CONSTRAINT "auction_event_changes_tenant_id_event_id_fkey" FOREIGN KEY ("tenant_id","event_id") REFERENCES "auction_events"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION auction_event_changes_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'auction_event_changes are append-only' USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER auction_event_changes_block_mutation BEFORE UPDATE OR DELETE ON "auction_event_changes" FOR EACH ROW EXECUTE FUNCTION auction_event_changes_block_mutation();

CREATE TABLE "auction_lots" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "process_id" UUID NOT NULL,
  "classification" TEXT,
  "legacy_classification_label" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PLANNED',
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auction_lots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_lots_status_chk" CHECK ("status" IN ('PLANNED','CANCELLED'))
);
CREATE UNIQUE INDEX "auction_lots_tenant_id_id_key" ON "auction_lots"("tenant_id","id");
CREATE UNIQUE INDEX "auction_lots_tenant_id_event_id_process_id_key" ON "auction_lots"("tenant_id","event_id","process_id");
CREATE INDEX "auction_lots_tenant_id_process_id_idx" ON "auction_lots"("tenant_id","process_id");
CREATE UNIQUE INDEX "auction_lots_one_active_process_key" ON "auction_lots"("tenant_id","process_id") WHERE "status" = 'PLANNED';
ALTER TABLE "auction_lots" ADD CONSTRAINT "auction_lots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_lots" ADD CONSTRAINT "auction_lots_tenant_id_event_id_fkey" FOREIGN KEY ("tenant_id","event_id") REFERENCES "auction_events"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_lots" ADD CONSTRAINT "auction_lots_tenant_id_process_id_fkey" FOREIGN KEY ("tenant_id","process_id") REFERENCES "impound_processes"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "auction_edicts" ADD COLUMN "event_id" UUID;
CREATE INDEX "auction_edicts_tenant_id_event_id_idx" ON "auction_edicts"("tenant_id","event_id");
ALTER TABLE "auction_edicts" ADD CONSTRAINT "auction_edicts_tenant_id_event_id_fkey" FOREIGN KEY ("tenant_id","event_id") REFERENCES "auction_events"("tenant_id","id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "auction_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auction_events_tenant_isolation" ON "auction_events" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "auction_event_changes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_event_changes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auction_event_changes_tenant_isolation" ON "auction_event_changes" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "auction_lots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_lots" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auction_lots_tenant_isolation" ON "auction_lots" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
