-- B-LEG-M14-05 (conserto do VOLTA do PR #680, achado A1) — a filial do registro histórico pertence à MESMA
-- organização do registro (D-M02-7: empresa antiga = filial dentro da organização). O índice é tenant-first e a FK
-- composta `(tenant_id, branch_id) → branches(tenant_id, id)` recusa filial de outra organização ou inexistente.
-- Aditiva: nenhuma coluna nova, nada apagado; `branch_id` nulo continua aceito. Transação explícita
-- (D-MIGRACAO-COM-TRANSACAO-EXPLICITA); drill em tests/legacy-import-branch-fk-migration-drill-db.test.ts.
BEGIN;

CREATE INDEX "historical_records_tenant_id_branch_id_idx" ON "historical_records"("tenant_id", "branch_id");

ALTER TABLE "historical_records" ADD CONSTRAINT "historical_records_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
