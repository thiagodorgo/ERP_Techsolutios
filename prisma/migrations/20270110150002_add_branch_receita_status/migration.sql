BEGIN;
ALTER TABLE branches
  ADD COLUMN receita_status text,
  ADD COLUMN receita_status_date date,
  ADD COLUMN receita_checked_at timestamptz(6),
  ADD COLUMN receita_lookup_id uuid,
  ADD CONSTRAINT branches_receita_lookup_fk FOREIGN KEY (tenant_id,receita_lookup_id)
    REFERENCES branch_receita_lookups(tenant_id,id) ON DELETE RESTRICT;
COMMIT;
