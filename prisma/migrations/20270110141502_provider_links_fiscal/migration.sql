BEGIN;

SET LOCAL row_security = off;

ALTER TABLE "fiscal_documents"
    ADD COLUMN "provider_connection_id" UUID,
    ADD COLUMN "provider" TEXT,
    ADD COLUMN "provider_source" TEXT,
    ADD COLUMN "provider_connection_kind" TEXT NOT NULL DEFAULT 'invoice',
    ADD CONSTRAINT "fiscal_documents_provider_stamp_check" CHECK (
        num_nonnulls("provider_connection_id", "provider", "provider_source") IN (0, 3)
        AND ("provider_source" IS NULL OR "provider_source" IN ('yard', 'organization_default'))
    ),
    ADD CONSTRAINT "fiscal_documents_provider_connection_kind_check"
        CHECK ("provider_connection_kind" = 'invoice'),
    ADD CONSTRAINT "fiscal_documents_provider_connection_fkey"
        FOREIGN KEY ("tenant_id", "provider_connection_id", "provider_connection_kind")
        REFERENCES "provider_connections" ("tenant_id", "id", "kind") ON DELETE RESTRICT NOT VALID;

DO $$
DECLARE
    orphan_count BIGINT;
BEGIN
    SELECT count(*) INTO orphan_count
    FROM "fiscal_documents" d
    WHERE d."provider_connection_id" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "provider_connections" c
        WHERE c."tenant_id" = d."tenant_id"
          AND c."id" = d."provider_connection_id"
          AND c."kind" = d."provider_connection_kind"
    );
    IF orphan_count > 0 THEN
        RAISE EXCEPTION 'provider_links_fiscal: % fiscal documents have no matching invoice connection in their organization', orphan_count;
    END IF;
END $$;

ALTER TABLE "fiscal_documents" VALIDATE CONSTRAINT "fiscal_documents_provider_connection_fkey";

COMMIT;
