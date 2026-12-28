BEGIN;
ALTER TABLE authority_removal_requests
  ADD COLUMN authority_arrival_confirmed_at timestamptz(6),
  ADD COLUMN authority_arrival_confirmed_by uuid,
  ADD CONSTRAINT authority_removal_requests_arrival_confirmation_pair_chk CHECK ((authority_arrival_confirmed_at IS NULL) = (authority_arrival_confirmed_by IS NULL)),
  ADD CONSTRAINT authority_removal_requests_arrival_confirmer_fk FOREIGN KEY (tenant_id, authority_arrival_confirmed_by) REFERENCES authority_credentials (tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
