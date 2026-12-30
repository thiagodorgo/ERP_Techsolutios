-- Correção do arrematante: ato novo, sem alterar a venda ou a autorização anterior.
-- Rollback: exportar o histórico; DROP TABLE auction_sale_winner_versions;
-- DROP FUNCTION auction_winner_versions_block_mutation();
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE auction_sale_winner_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL,
  process_id UUID NOT NULL, sale_id UUID NOT NULL, party_id UUID NOT NULL, role_id UUID NOT NULL,
  previous_id UUID, reason TEXT, recorded_by UUID NOT NULL, recorded_at TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT auction_winner_versions_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT auction_winner_versions_sale_id_key UNIQUE (tenant_id, sale_id, id),
  CONSTRAINT auction_winner_versions_process_fkey FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT auction_winner_versions_sale_fkey FOREIGN KEY (tenant_id, sale_id) REFERENCES auction_attempts(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT auction_winner_versions_party_fkey FOREIGN KEY (tenant_id, party_id) REFERENCES parties(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT auction_winner_versions_role_fkey FOREIGN KEY (tenant_id, role_id) REFERENCES process_party_roles(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT auction_winner_versions_actor_fkey FOREIGN KEY (tenant_id, recorded_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT auction_winner_versions_previous_fkey FOREIGN KEY (tenant_id, sale_id, previous_id) REFERENCES auction_sale_winner_versions(tenant_id, sale_id, id) ON DELETE RESTRICT,
  CONSTRAINT auction_winner_versions_reason_chk CHECK (previous_id IS NULL OR (reason IS NOT NULL AND length(trim(reason)) BETWEEN 1 AND 1000)),
  CONSTRAINT auction_winner_versions_not_self_chk CHECK (previous_id IS DISTINCT FROM id)
);
CREATE UNIQUE INDEX auction_winner_versions_root_key ON auction_sale_winner_versions(tenant_id, sale_id) WHERE previous_id IS NULL;
CREATE UNIQUE INDEX auction_winner_versions_successor_key ON auction_sale_winner_versions(tenant_id, previous_id) WHERE previous_id IS NOT NULL;
CREATE INDEX auction_winner_versions_process_idx ON auction_sale_winner_versions(tenant_id, process_id);
CREATE FUNCTION auction_winner_versions_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'auction_sale_winner_versions is append-only' USING ERRCODE='restrict_violation'; END;
$$;
CREATE TRIGGER auction_winner_versions_block_mutation BEFORE UPDATE OR DELETE ON auction_sale_winner_versions
FOR EACH ROW EXECUTE FUNCTION auction_winner_versions_block_mutation();
ALTER TABLE auction_sale_winner_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auction_sale_winner_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY auction_winner_versions_tenant_isolation ON auction_sale_winner_versions
  USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
COMMIT;
