-- B-LEG-M03-03d: observações append-only de encargos. Rollback manual: DROP TABLE process_charge_comments CASCADE.
BEGIN;

CREATE TABLE process_charge_comments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  process_id uuid NOT NULL,
  charge_id uuid,
  author_user_id uuid NOT NULL,
  body text NOT NULL,
  alert boolean NOT NULL DEFAULT false,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT process_charge_comments_pkey PRIMARY KEY (id),
  CONSTRAINT process_charge_comments_body_chk CHECK (char_length(body) BETWEEN 1 AND 2000),
  CONSTRAINT process_charge_comments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT process_charge_comments_tenant_id_process_id_fkey FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT process_charge_comments_tenant_id_charge_id_fkey FOREIGN KEY (tenant_id, charge_id) REFERENCES process_charges(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT process_charge_comments_tenant_id_author_user_id_fkey FOREIGN KEY (tenant_id, author_user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX process_charge_comments_tenant_id_id_key ON process_charge_comments(tenant_id, id);
CREATE INDEX process_charge_comments_tenant_id_process_id_created_at_idx ON process_charge_comments(tenant_id, process_id, created_at);
CREATE INDEX process_charge_comments_tenant_id_charge_id_idx ON process_charge_comments(tenant_id, charge_id);

CREATE FUNCTION block_process_charge_comment_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'process_charge_comments are append-only' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER process_charge_comments_block_mutation
  BEFORE UPDATE OR DELETE ON process_charge_comments
  FOR EACH ROW EXECUTE FUNCTION block_process_charge_comment_mutation();

ALTER TABLE process_charge_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE process_charge_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY process_charge_comments_tenant_isolation ON process_charge_comments
  USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

COMMIT;
