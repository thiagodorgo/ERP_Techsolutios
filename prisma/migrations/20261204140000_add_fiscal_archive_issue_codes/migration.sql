-- B-LEG-M07-08 — área de espera fiscal do arquivo antigo. A lista fechada de códigos do B-LEG-M14-06 passa a
-- aceitar os dois códigos FIS_* que o plano do M07 (§3.3 e §6.8) exige para a carga das notas antigas:
--   FIS_STATUS_UNKNOWN   — df_status fora do mapa de situações (a nota é preservada, sem tradução inventada);
--   FIS_PROCESS_UNLINKED — nota sem df_id_veic, isto é, sem vínculo com o veículo/processo.
-- Aditiva: os 10 códigos existentes continuam aceitos, nenhuma tabela/coluna/linha muda, RLS e grants intactos.
-- O CHECK é recriado na MESMA transação: não há janela em que a tabela fique sem a trava de domínio.
-- Rollback:
--   ALTER TABLE "legacy_import_issues" DROP CONSTRAINT "legacy_import_issues_issue_code_check";
--   ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (
--     'DATE_IMPOSSIBLE', 'TEST_ROW', 'NO_EXIT_DATE', 'AMBIGUOUS_OPEN_STATE', 'MISSING_MEDIA',
--     'ORPHAN_PARENT', 'UNKNOWN_CODE', 'DUPLICATE_PERSON', 'CREDENTIAL_REMOVED', 'MONEY_UNEXPLAINED'));
BEGIN;

ALTER TABLE "legacy_import_issues"
  DROP CONSTRAINT "legacy_import_issues_issue_code_check";

ALTER TABLE "legacy_import_issues"
  ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (
    'DATE_IMPOSSIBLE', 'TEST_ROW', 'NO_EXIT_DATE', 'AMBIGUOUS_OPEN_STATE', 'MISSING_MEDIA',
    'ORPHAN_PARENT', 'UNKNOWN_CODE', 'DUPLICATE_PERSON', 'CREDENTIAL_REMOVED', 'MONEY_UNEXPLAINED',
    'FIS_STATUS_UNKNOWN', 'FIS_PROCESS_UNLINKED'
  ));

COMMIT;
