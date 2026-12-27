BEGIN;

ALTER TABLE fiscal_documents
  ADD COLUMN issue_identity_version integer,
  ADD COLUMN issue_reissue boolean,
  ADD CONSTRAINT fiscal_documents_issue_identity_chk CHECK (
    (issue_identity_version IS NULL AND issue_reissue IS NULL)
    OR (issue_identity_version IS NOT NULL AND issue_identity_version = 2 AND issue_reissue IS NOT NULL)
  );

COMMIT;

-- down (operational rollback only, before writes using identity v2)
--   ALTER TABLE fiscal_documents DROP CONSTRAINT fiscal_documents_issue_identity_chk,
--     DROP COLUMN issue_reissue, DROP COLUMN issue_identity_version;
