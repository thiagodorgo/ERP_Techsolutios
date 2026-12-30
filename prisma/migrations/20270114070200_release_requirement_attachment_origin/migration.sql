BEGIN;

ALTER TABLE "release_requirement_checks"
  ADD COLUMN "attachment_automatic" BOOLEAN,
  ADD CONSTRAINT "release_requirement_checks_automatic_attachment_check"
    CHECK ("attachment_automatic" IS NOT TRUE OR "attachment_id" IS NOT NULL);

COMMIT;
