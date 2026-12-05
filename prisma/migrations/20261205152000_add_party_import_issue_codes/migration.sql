-- B-LEG-M08-08 F1 — amplia apenas o CHECK da área de espera do legado.
-- Os 12 códigos anteriores permanecem aceitos; nenhuma linha é alterada.
-- Rollback, somente depois de resolver ou retirar pendências dos 10 códigos novos:
--   BEGIN;
--   ALTER TABLE "legacy_import_issues" DROP CONSTRAINT "legacy_import_issues_issue_code_check";
--   ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (
--     'DATE_IMPOSSIBLE', 'TEST_ROW', 'NO_EXIT_DATE', 'AMBIGUOUS_OPEN_STATE', 'MISSING_MEDIA',
--     'ORPHAN_PARENT', 'UNKNOWN_CODE', 'DUPLICATE_PERSON', 'CREDENTIAL_REMOVED', 'MONEY_UNEXPLAINED',
--     'FIS_STATUS_UNKNOWN', 'FIS_PROCESS_UNLINKED'));
--   COMMIT;
BEGIN;

ALTER TABLE "legacy_import_issues"
  DROP CONSTRAINT "legacy_import_issues_issue_code_check";

ALTER TABLE "legacy_import_issues"
  ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (
    'DATE_IMPOSSIBLE', 'TEST_ROW', 'NO_EXIT_DATE', 'AMBIGUOUS_OPEN_STATE', 'MISSING_MEDIA',
    'ORPHAN_PARENT', 'UNKNOWN_CODE', 'DUPLICATE_PERSON', 'CREDENTIAL_REMOVED', 'MONEY_UNEXPLAINED',
    'FIS_STATUS_UNKNOWN', 'FIS_PROCESS_UNLINKED',
    'DOCUMENTO_INVALIDO', 'DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO', 'PROCURADOR_SEM_DADOS',
    'CONDUTOR_PAPEL_AMBIGUO', 'EMAIL_INVALIDO', 'FONE_COM_TEXTO',
    'CONTA_BANCARIA_A_CONFIRMAR', 'PESSOA_SEM_NOME', 'TABELA_SEM_USO_NO_CODIGO', 'MEDICAO_MISTURADA'
  ));

COMMIT;
