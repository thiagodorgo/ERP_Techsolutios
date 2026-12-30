BEGIN;

ALTER TABLE public.process_charges
  ADD CONSTRAINT process_charges_tenant_process_id_key
  UNIQUE (tenant_id, process_id, id);

ALTER TABLE public.process_charge_comments
  ADD CONSTRAINT process_charge_comments_charge_process_fkey
  FOREIGN KEY (tenant_id, process_id, charge_id)
  REFERENCES public.process_charges (tenant_id, process_id, id)
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
