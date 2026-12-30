BEGIN;

ALTER TABLE attachments
  ADD COLUMN purge_requested_at timestamptz(6),
  ADD CONSTRAINT attachments_pending_purge_non_fiscal_check
    CHECK (purge_requested_at IS NULL OR entity_type <> 'fiscal_manual_document');

CREATE INDEX attachments_pending_purge_by_tenant_idx
  ON attachments (tenant_id, id)
  WHERE purge_requested_at IS NOT NULL AND deleted_at IS NULL;

COMMIT;
