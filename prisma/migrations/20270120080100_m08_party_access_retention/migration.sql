BEGIN;

ALTER TABLE "party_data_access_logs"
  ADD COLUMN "legal_basis" TEXT,
  ADD COLUMN "retention_until" TIMESTAMPTZ(6);

-- Backfill changes only the new metadata. Restore the existing append-only trigger
-- in this same transaction; a migration failure rolls the entire change back.
ALTER TABLE "party_data_access_logs" DISABLE TRIGGER "party_data_access_logs_block_mutation";
UPDATE "party_data_access_logs"
   SET "legal_basis" = 'LEGAL_OBLIGATION',
       "retention_until" = (("accessed_at" AT TIME ZONE 'UTC') + interval '5 years') AT TIME ZONE 'UTC';
ALTER TABLE "party_data_access_logs" ENABLE TRIGGER "party_data_access_logs_block_mutation";

ALTER TABLE "party_data_access_logs"
  ALTER COLUMN "legal_basis" SET DEFAULT 'LEGAL_OBLIGATION',
  ALTER COLUMN "legal_basis" SET NOT NULL,
  ALTER COLUMN "retention_until" SET DEFAULT (now() + interval '5 years'),
  ALTER COLUMN "retention_until" SET NOT NULL,
  ADD CONSTRAINT "party_data_access_logs_legal_basis_chk"
    CHECK ("legal_basis" IN ('LEGAL_OBLIGATION', 'REGULAR_EXERCISE_OF_RIGHTS')),
  ADD CONSTRAINT "party_data_access_logs_retention_chk"
    CHECK ("retention_until" >= (("accessed_at" AT TIME ZONE 'UTC') + interval '5 years') AT TIME ZONE 'UTC');

-- Every existing writer receives the same retention policy, including raw SQL.
-- The append-only trigger above continues to prevent all UPDATE and DELETE.
CREATE FUNCTION "party_data_access_logs_set_retention"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.retention_until := ((NEW.accessed_at AT TIME ZONE 'UTC') + interval '5 years') AT TIME ZONE 'UTC';
  RETURN NEW;
END;
$$;
CREATE TRIGGER "party_data_access_logs_set_retention"
  BEFORE INSERT ON "party_data_access_logs"
  FOR EACH ROW EXECUTE FUNCTION "party_data_access_logs_set_retention"();

COMMIT;
