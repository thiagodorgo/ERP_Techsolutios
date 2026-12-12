-- B-LEG-M09-04a / A-1 — fecha a integridade tenant-first da unidade da autoridade na solicitação.
-- Pré-condição operacional: antes do deploy, a consulta anti-join entre authority_removal_requests e
-- authority_units deve devolver zero linhas. Migração aditiva: nenhuma linha existente é alterada.
-- Rollback: ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_tenant_id_authority_unit_id_fkey";

BEGIN;

ALTER TABLE "authority_removal_requests"
  ADD CONSTRAINT "authority_removal_requests_tenant_id_authority_unit_id_fkey"
  FOREIGN KEY ("tenant_id", "authority_unit_id")
  REFERENCES "authority_units"("tenant_id", "id")
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

COMMIT;
