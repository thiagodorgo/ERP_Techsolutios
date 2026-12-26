BEGIN;
ALTER TABLE commission_policies ADD COLUMN yard_id UUID;
ALTER TABLE commission_policies ADD CONSTRAINT commission_policies_yard_fkey FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE payout_recipients ADD COLUMN effective_from TIMESTAMPTZ;
COMMIT;
