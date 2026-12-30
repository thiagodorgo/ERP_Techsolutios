export const LEGACY_IMPORT_ISSUE_CODES = [
  "DATE_IMPOSSIBLE",
  "TEST_ROW",
  "NO_EXIT_DATE",
  "AMBIGUOUS_OPEN_STATE",
  "MISSING_MEDIA",
  "ORPHAN_PARENT",
  "UNKNOWN_CODE",
  "DUPLICATE_PERSON",
  "CREDENTIAL_REMOVED",
  "MONEY_UNEXPLAINED",
  // B-LEG-M07-08 — espera fiscal do arquivo antigo: situação fora do mapa e nota sem vínculo com o veículo/processo.
  "FIS_STATUS_UNKNOWN",
  "FIS_PROCESS_UNLINKED",
  "DOCUMENTO_INVALIDO",
  "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO",
  "PROCURADOR_SEM_DADOS",
  "CONDUTOR_PAPEL_AMBIGUO",
  "EMAIL_INVALIDO",
  "FONE_COM_TEXTO",
  "CONTA_BANCARIA_A_CONFIRMAR",
  "PESSOA_SEM_NOME",
  "TABELA_SEM_USO_NO_CODIGO",
  "MEDICAO_MISTURADA",
  // B-LEG-M05-05 F1 — códigos novos entram após os da migração anterior.
  "M05_E01",
  "M05_E02",
  "M05_E03",
  "M05_E04",
  "M05_E05",
  "M05_E06",
  // B-LEG-M12-01 (fatia 01a0) — códigos geográficos entram na mesma trava.
  "GEOGRAPHIC_EMPTY_CODE",
  "GEOGRAPHIC_EXTRA_UF",
  "GEOGRAPHIC_NAME_MISMATCH",
  // B-LEG-M06-08a — espera da importação histórica de leilões.
  "AUC_EVENT_SEM_ORGANIZACAO",
  "AUC_EVENT_SEM_DATA",
  "AUC_CLASSIFICACAO_SEM_MAPA",
  "AUC_LOTE_SEM_EVENTO",
  "AUC_LOTE_SEM_PROCESSO",
  "AUC_DATA_DIVERGENTE",
  "AUC_IDENTIDADE_LEILOEIRO_DIVERGE",
  "AUC_BLOQUEIO_SEM_FUNDAMENTO",
  "AUC_LEILAO_DE_OUTRA_ORGANIZACAO",
  // B-LEG-M05-05 F2 — perfil de repasse ausente entra por último (ordem da migração 20261218010000).
  "M05_E07",
  // B-CADASTROS-COMPLETOS (F12) — linha do sistema antigo sem o mínimo para nascer (migração 20261225233000).
  "hold_missing_criteria",
  // B-PATIO-FILIAL-OBRIGATORIA F2 — filial do pátio divergente entra por último (migração 20261226040100_add_patio_filial_issue_codes).
  "PATIO_FILIAL_DIVERGENTE",
  // B-LEG-M05-08b — espera da projeção das apresentações antigas (veiculos_apresentar) entra por último
  // (migração 20261230120000_add_m05_presentation_issue_codes). M05_E07 já pertence ao perfil de repasse (F2).
  "M05_E08",
  "M05_E09",
  "M05_E10",
  "M05_E11",
  "M05_E12",
  "M05_E13",
] as const;
export type LegacyImportIssueCode = (typeof LEGACY_IMPORT_ISSUE_CODES)[number];

export const LEGACY_IMPORT_ISSUE_SEVERITIES = ["blocking", "review", "info"] as const;
export type LegacyImportIssueSeverity = (typeof LEGACY_IMPORT_ISSUE_SEVERITIES)[number];

export const LEGACY_IMPORT_ISSUE_STATES = ["open", "resolved", "accepted", "promoted"] as const;
export type LegacyImportIssueState = (typeof LEGACY_IMPORT_ISSUE_STATES)[number];

export type LegacyImportIssueDraft = {
  readonly sourceTable: string;
  readonly sourceKeyRef: string;
  readonly issueCode: LegacyImportIssueCode;
  readonly severity: LegacyImportIssueSeverity;
  readonly reason: string;
};

export type LegacyImportIssueDto = {
  readonly id: string;
  readonly archiveRecordId: string | null;
  readonly completion?: {
    readonly kind: "yard" | "user";
    readonly yardRef: string;
    readonly yardName: string;
    readonly label: string;
    readonly fields: readonly string[];
    readonly yardOptions?: readonly { readonly id: string; readonly name: string }[];
    readonly profileOptions?: readonly { readonly id: string; readonly name: string }[];
  };
  readonly importBatchId: string;
  readonly sourceTable: string;
  readonly issueCode: LegacyImportIssueCode;
  readonly severity: LegacyImportIssueSeverity;
  readonly state: LegacyImportIssueState;
  readonly reason: string;
  readonly resolutionNote: string | null;
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
};
