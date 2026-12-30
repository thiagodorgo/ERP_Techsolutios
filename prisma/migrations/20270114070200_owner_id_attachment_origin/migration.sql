BEGIN;

ALTER TABLE "release_requirement_checks"
  ADD COLUMN "owner_id_attachment_automatic" BOOLEAN;

COMMIT;
