BEGIN;

CREATE TABLE additional_service_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  client_action_id varchar(128) NOT NULL CHECK (char_length(client_action_id) > 0),
  code text NOT NULL,
  label text NOT NULL,
  unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0 AND unit_price < 'NaN'::numeric),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT additional_service_requests_requester_fkey
    FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT additional_service_request_action_key UNIQUE (tenant_id, requested_by, client_action_id)
);

ALTER TABLE additional_service_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE additional_service_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY additional_service_requests_tenant ON additional_service_requests
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
