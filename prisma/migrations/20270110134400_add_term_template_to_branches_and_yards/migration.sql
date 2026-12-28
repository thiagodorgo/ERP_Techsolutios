-- ROLLBACK (manual):
--   ALTER TABLE "yards" DROP CONSTRAINT "yards_term_template_check", DROP COLUMN "term_template";
--   ALTER TABLE "branches" DROP CONSTRAINT "branches_term_template_check", DROP COLUMN "term_template";
BEGIN;

ALTER TABLE "branches"
  ADD COLUMN "term_template" TEXT NOT NULL DEFAULT 'DEFAULT',
  ADD CONSTRAINT "branches_term_template_check" CHECK ("term_template" IN ('DEFAULT', 'PRF'));

ALTER TABLE "yards"
  ADD COLUMN "term_template" TEXT NOT NULL DEFAULT 'DEFAULT',
  ADD CONSTRAINT "yards_term_template_check" CHECK ("term_template" IN ('DEFAULT', 'PRF'));

COMMIT;
