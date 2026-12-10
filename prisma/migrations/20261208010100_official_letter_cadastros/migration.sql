BEGIN;

ALTER TABLE "branches"
  ADD COLUMN "letterhead_geometry" TEXT,
  ADD CONSTRAINT "branches_letterhead_geometry_check"
    CHECK ("letterhead_geometry" IS NULL OR "letterhead_geometry" IN ('letterhead_70x70_120x70', 'letterhead_270x99'));

CREATE TABLE "official_auctioneers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID,
  "name" TEXT NOT NULL,
  "registration_number" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "official_auctioneers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "official_auctioneers_status_check" CHECK ("status" IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT "official_auctioneers_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "official_auctioneers_branch_fk" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "official_auctioneers_tenant_id_id_key" ON "official_auctioneers"("tenant_id", "id");
CREATE INDEX "official_auctioneers_tenant_name_idx" ON "official_auctioneers"("tenant_id", "name");
CREATE INDEX "official_auctioneers_tenant_status_idx" ON "official_auctioneers"("tenant_id", "status");

CREATE TABLE "auction_edict_official_auctioneers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "auction_edict_id" UUID NOT NULL,
  "official_auctioneer_id" UUID NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "auction_edict_official_auctioneers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "auction_edict_official_auctioneers_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "auction_edict_official_auctioneers_edict_fk" FOREIGN KEY ("tenant_id", "auction_edict_id") REFERENCES "auction_edicts"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "auction_edict_official_auctioneers_auctioneer_fk" FOREIGN KEY ("tenant_id", "official_auctioneer_id") REFERENCES "official_auctioneers"("tenant_id", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "auction_edict_official_auctioneers_tenant_id_id_key" ON "auction_edict_official_auctioneers"("tenant_id", "id");
CREATE UNIQUE INDEX "auction_edict_official_auctioneers_tenant_edict_key" ON "auction_edict_official_auctioneers"("tenant_id", "auction_edict_id");
CREATE INDEX "auction_edict_official_auctioneers_tenant_auctioneer_idx" ON "auction_edict_official_auctioneers"("tenant_id", "official_auctioneer_id");

CREATE TABLE "official_signatories" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "authority_unit_id" UUID,
  "signatory_role" TEXT NOT NULL,
  "document_type" TEXT NOT NULL,
  "full_name" TEXT NOT NULL,
  "position" TEXT NOT NULL,
  "registration_number" TEXT,
  "functional_card" TEXT,
  "attachment_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "valid_from" TIMESTAMPTZ(6) NOT NULL,
  "valid_until" TIMESTAMPTZ(6) NOT NULL,
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "official_signatories_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "official_signatories_role_check" CHECK ("signatory_role" IN ('AUTHORITY', 'REPRESENTATIVE')),
  CONSTRAINT "official_signatories_document_check" CHECK ("document_type" = 'NOTIFICATION_LETTER'),
  CONSTRAINT "official_signatories_status_check" CHECK ("status" IN ('ACTIVE', 'EXPIRED', 'REVOKED')),
  CONSTRAINT "official_signatories_window_check" CHECK ("valid_from" <= "valid_until"),
  CONSTRAINT "official_signatories_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "official_signatories_branch_fk" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "official_signatories_authority_fk" FOREIGN KEY ("tenant_id", "authority_unit_id") REFERENCES "authority_units"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "official_signatories_attachment_fk" FOREIGN KEY ("tenant_id", "attachment_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "official_signatories_tenant_id_id_key" ON "official_signatories"("tenant_id", "id");
CREATE UNIQUE INDEX "official_signatories_tenant_branch_document_role_key" ON "official_signatories"("tenant_id", "branch_id", "document_type", "signatory_role");
CREATE INDEX "official_signatories_tenant_authority_idx" ON "official_signatories"("tenant_id", "authority_unit_id");
CREATE INDEX "official_signatories_tenant_status_idx" ON "official_signatories"("tenant_id", "status");

CREATE TABLE "official_authority_seals" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "authority_unit_id" UUID NOT NULL,
  "attachment_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "authorized_from" TIMESTAMPTZ(6) NOT NULL,
  "authorized_until" TIMESTAMPTZ(6),
  "created_by" UUID NOT NULL,
  "updated_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "official_authority_seals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "official_authority_seals_status_check" CHECK ("status" IN ('ACTIVE', 'REVOKED')),
  CONSTRAINT "official_authority_seals_window_check" CHECK ("authorized_until" IS NULL OR "authorized_from" <= "authorized_until"),
  CONSTRAINT "official_authority_seals_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "official_authority_seals_branch_fk" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "official_authority_seals_authority_fk" FOREIGN KEY ("tenant_id", "authority_unit_id") REFERENCES "authority_units"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "official_authority_seals_attachment_fk" FOREIGN KEY ("tenant_id", "attachment_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "official_authority_seals_tenant_id_id_key" ON "official_authority_seals"("tenant_id", "id");
CREATE UNIQUE INDEX "official_authority_seals_tenant_branch_authority_key" ON "official_authority_seals"("tenant_id", "branch_id", "authority_unit_id");
CREATE INDEX "official_authority_seals_tenant_authority_idx" ON "official_authority_seals"("tenant_id", "authority_unit_id");

ALTER TABLE "official_auctioneers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "official_auctioneers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "official_auctioneers_tenant_isolation" ON "official_auctioneers" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "auction_edict_official_auctioneers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "auction_edict_official_auctioneers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "auction_edict_official_auctioneers_tenant_isolation" ON "auction_edict_official_auctioneers" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "official_signatories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "official_signatories" FORCE ROW LEVEL SECURITY;
CREATE POLICY "official_signatories_tenant_isolation" ON "official_signatories" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER TABLE "official_authority_seals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "official_authority_seals" FORCE ROW LEVEL SECURITY;
CREATE POLICY "official_authority_seals_tenant_isolation" ON "official_authority_seals" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
