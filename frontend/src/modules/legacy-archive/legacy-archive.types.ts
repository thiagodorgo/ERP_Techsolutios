// B-LEG-M14-08 — contrato frontend do arquivo do sistema antigo.
// Fonte: src/modules/legacy-archive/legacy-archive.{types,validators,routes}.ts (GET /legacy-archive/records) e
// src/modules/legacy-import/legacy-import-issues.types.ts (GET/POST /legacy-import/issues). Só leitura.

export const LEGACY_ARCHIVE_SCREENS = ["yard", "people", "access_log", "media"] as const;
export type LegacyArchiveScreen = (typeof LEGACY_ARCHIVE_SCREENS)[number];

export const LEGACY_SCREEN_LABELS: Readonly<Record<LegacyArchiveScreen, string>> = {
  yard: "Pátio e veículos",
  people: "Pessoas e perfis",
  access_log: "Acessos antigos",
  media: "Acervo de mídia",
};

export const LEGACY_SCREEN_SOURCES: Readonly<Record<LegacyArchiveScreen, readonly string[]>> = {
  yard: [
    "bloqueios", "config", "conta_corrente", "duvidas", "feriados_municipais", "imobilizado_veiculos",
    "itens_planilha", "itens_planilha_setor_antiga", "marcas_fipe", "mensagens", "modelos_fipe",
    "notificacao", "origem_veiculos_uf", "ramos", "situacoes", "status_notificacao", "status_veiculos",
    "teste", "tipo_veiculo_empresa", "tipo_veiculo_fipe", "token", "veiculos_renajud", "webhook",
    "patios", "patio_split", "itens_planilha_setor_split",
    "documentos_fiscais", "tabela_servicos", "unid_fed",
  ],
  people: ["perfil", "usuarios", "pessoas"],
  access_log: ["log", "log_navegacao"],
  media: ["fotos"],
};

export const LEGACY_FINANCIAL_SOURCES: readonly string[] = ["conta_corrente", "webhook", "itens_planilha", "itens_planilha_setor_antiga", "patios", "patio_split", "itens_planilha_setor_split", "pessoas", "documentos_fiscais", "tabela_servicos", "unid_fed"];

export type LegacyArchiveRecord = {
  readonly id: string;
  readonly sourceTable: string;
  readonly recordClass: string;
  readonly periodState: string;
  readonly businessDate: string | null;
  readonly payloadSchemaVersion: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly importedAt: string;
};

export type LegacyArchiveSource = "api" | "mock" | "fallback" | "forbidden";

export type LegacyArchiveData = {
  readonly records: readonly LegacyArchiveRecord[];
  readonly nextCursor: string | null;
  readonly source: LegacyArchiveSource;
  readonly stale: boolean;
};

export function emptyLegacyArchiveData(source: LegacyArchiveSource): LegacyArchiveData {
  return { records: [], nextCursor: null, source, stale: false };
}

export type LegacyArchiveApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type LegacyArchiveFilters = {
  readonly screen: LegacyArchiveScreen;
  readonly sourceTable: string;
};

export type LegacyImportIssue = {
  readonly id: string;
  readonly importBatchId: string;
  readonly sourceTable: string;
  readonly sourceKeyRef: string;
  readonly issueCode: string;
  readonly severity: "blocking" | "review" | "info";
  readonly state: "open" | "resolved" | "accepted" | "promoted";
  readonly reason: string;
  readonly resolutionNote: string | null;
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
};

export type LegacyHoldsSource = "api" | "mock" | "fallback" | "forbidden";

export type LegacyHoldsData = {
  readonly issues: readonly LegacyImportIssue[];
  readonly source: LegacyHoldsSource;
};

export function emptyLegacyHoldsData(source: LegacyHoldsSource): LegacyHoldsData {
  return { issues: [], source };
}
