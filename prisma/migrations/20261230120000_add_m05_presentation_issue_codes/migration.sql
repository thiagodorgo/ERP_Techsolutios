-- B-LEG-M05-08b — amplia a trava da área de espera com os seis códigos da projeção das apresentações antigas
-- (veiculos_apresentar). M05_E07 já pertence ao perfil de repasse (20261219224711); os códigos novos entram por
-- último, na ordem da convenção do catálogo. Rótulos (frontend/legacy-archive.labels.ts): E08 Vínculo obrigatório
-- ausente; E09 Correspondência ambígua; E10 Data impossível; E11 Conteúdo ilegível; E12 Situação incompatível;
-- E13 Divergência de origem ou reconciliação.
-- Rollback, somente depois de resolver ou retirar pendências dos códigos novos:
--   BEGIN;
--   ALTER TABLE "legacy_import_issues" DROP CONSTRAINT "legacy_import_issues_issue_code_check";
--   ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (
--     'DATE_IMPOSSIBLE', 'TEST_ROW', 'NO_EXIT_DATE', 'AMBIGUOUS_OPEN_STATE', 'MISSING_MEDIA',
--     'ORPHAN_PARENT', 'UNKNOWN_CODE', 'DUPLICATE_PERSON', 'CREDENTIAL_REMOVED', 'MONEY_UNEXPLAINED',
--     'FIS_STATUS_UNKNOWN', 'FIS_PROCESS_UNLINKED',
--     'DOCUMENTO_INVALIDO', 'DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO', 'PROCURADOR_SEM_DADOS',
--     'CONDUTOR_PAPEL_AMBIGUO', 'EMAIL_INVALIDO', 'FONE_COM_TEXTO',
--     'CONTA_BANCARIA_A_CONFIRMAR', 'PESSOA_SEM_NOME', 'TABELA_SEM_USO_NO_CODIGO', 'MEDICAO_MISTURADA',
--     'M05_E01', 'M05_E02', 'M05_E03', 'M05_E04', 'M05_E05', 'M05_E06',
--     'GEOGRAPHIC_EMPTY_CODE', 'GEOGRAPHIC_EXTRA_UF', 'GEOGRAPHIC_NAME_MISMATCH',
--     'AUC_EVENT_SEM_ORGANIZACAO', 'AUC_EVENT_SEM_DATA', 'AUC_CLASSIFICACAO_SEM_MAPA',
--     'AUC_LOTE_SEM_EVENTO', 'AUC_LOTE_SEM_PROCESSO', 'AUC_DATA_DIVERGENTE',
--     'AUC_IDENTIDADE_LEILOEIRO_DIVERGE', 'AUC_BLOQUEIO_SEM_FUNDAMENTO',
--     'AUC_LEILAO_DE_OUTRA_ORGANIZACAO',
--     'M05_E07', 'hold_missing_criteria', 'PATIO_FILIAL_DIVERGENTE'));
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
    'CONTA_BANCARIA_A_CONFIRMAR', 'PESSOA_SEM_NOME', 'TABELA_SEM_USO_NO_CODIGO', 'MEDICAO_MISTURADA',
    'M05_E01', 'M05_E02', 'M05_E03', 'M05_E04', 'M05_E05', 'M05_E06',
    'GEOGRAPHIC_EMPTY_CODE', 'GEOGRAPHIC_EXTRA_UF', 'GEOGRAPHIC_NAME_MISMATCH',
    'AUC_EVENT_SEM_ORGANIZACAO', 'AUC_EVENT_SEM_DATA', 'AUC_CLASSIFICACAO_SEM_MAPA',
    'AUC_LOTE_SEM_EVENTO', 'AUC_LOTE_SEM_PROCESSO', 'AUC_DATA_DIVERGENTE',
    'AUC_IDENTIDADE_LEILOEIRO_DIVERGE', 'AUC_BLOQUEIO_SEM_FUNDAMENTO',
    'AUC_LEILAO_DE_OUTRA_ORGANIZACAO',
    'M05_E07', 'hold_missing_criteria', 'PATIO_FILIAL_DIVERGENTE',
    'M05_E08', 'M05_E09', 'M05_E10', 'M05_E11', 'M05_E12', 'M05_E13'
  ));

COMMIT;
