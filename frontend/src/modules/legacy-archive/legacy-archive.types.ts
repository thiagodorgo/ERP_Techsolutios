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
    "vistoria", "vistoria1", "vistoriacarro", "vistoriamoto", "vistoriacaminhao", "vistoriareboque",
    "conferencia_evidencia", "bloqueios", "config", "conta_corrente", "duvidas", "feriados_municipais", "imobilizado_veiculos",
    "itens_planilha", "itens_planilha_setor_antiga", "marcas_fipe", "mensagens", "modelos_fipe",
    "notificacao", "origem_veiculos_uf", "ramos", "situacoes", "status_notificacao", "status_veiculos",
    "teste", "tipo_veiculo_empresa", "tipo_veiculo_fipe", "token", "veiculos_renajud", "webhook",
    "patios", "patio_split", "itens_planilha_setor_split",
    "documentos_fiscais", "tabela_servicos", "unid_fed",
    "auto_socorro_planilha", "contas", "itens_planilha_setor", "patios_planilha", "plataforma",
    "plataforma_pessoa", "plataforma_valores", "tipo_veiculo", "veiculos", "veiculos_adicional", "veiculos_custo", "veiculos_itens",
  ],
  people: ["perfil", "usuarios", "pessoas"],
  access_log: ["log", "log_navegacao"],
  media: ["fotos"],
};

export const LEGACY_FINANCIAL_SOURCES: readonly string[] = [
    "auto_socorro_planilha", "contas", "itens_planilha_setor", "patios_planilha", "plataforma",
    "plataforma_pessoa", "plataforma_valores", "tipo_veiculo", "veiculos", "veiculos_adicional", "veiculos_custo", "veiculos_itens",
    "conferencia_evidencia", "conta_corrente", "webhook", "itens_planilha", "itens_planilha_setor_antiga", "patios", "patio_split", "itens_planilha_setor_split", "pessoas", "documentos_fiscais", "tabela_servicos", "unid_fed"];

// B-LEG-M11-08b — contexto de pessoas que o servidor junta a cada registro de `usuarios` (espelho de
// `src/modules/legacy-archive/legacy-archive-people.ts`). `migration` só vem para quem vê o destino (Q-08B-1 = A) e
// `lastAccessOn` só para quem lê os acessos antigos (Q-08B-2 = A); sem a permissão, a chave nem aparece.
export type LegacyUserSituation = "ativo" | "inativo" | "apagado" | "oculto";

export const LEGACY_DESTINATION_STATUSES = [
  "awaiting_invitation", "blocked_historical", "identity_pending", "permission_pending", "scope_pending", "authority_review",
] as const;
export type LegacyDestinationStatus = (typeof LEGACY_DESTINATION_STATUSES)[number];
export type LegacyDestinationFilterValue = LegacyDestinationStatus | "without_decision";

export type LegacyPeopleMigration = {
  readonly status: string;
  readonly reason: string;
  readonly nextAction: string;
};

export type LegacyPeopleContext = {
  readonly situation: LegacyUserSituation;
  readonly profileName: string | null;
  readonly lotation: {
    readonly yard: string | null;
    readonly sector: string | null;
    readonly uop: string | null;
    readonly delegacia: string | null;
  };
  readonly migration?: LegacyPeopleMigration | null;
  readonly lastAccessOn?: string | null;
};

export type LegacyArchiveRecord = {
  readonly id: string;
  readonly sourceTable: string;
  readonly recordClass: string;
  readonly periodState: string;
  readonly businessDate: string | null;
  readonly payloadSchemaVersion: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly importedAt: string;
  readonly legacyContext?: LegacyPeopleContext;
  /**
   * B-GRV-CARGA-EXCLUIDOS F5 — o FATO de exclusão calculado no servidor (`toLegacyArchiveRecordDto`,
   * `legacy-archive.dto.ts`): o rótulo "Excluído no sistema antigo" vem daqui, nunca de interpretação do payload
   * na tela. Opcional só porque registros de fixtures anteriores não o trazem; o servidor sempre envia.
   */
  readonly deletedInSource?: boolean;
};

export type LegacyArchiveSource = "api" | "mock" | "fallback" | "forbidden";

export type LegacyArchiveData = {
  readonly records: readonly LegacyArchiveRecord[];
  readonly nextCursor: string | null;
  readonly source: LegacyArchiveSource;
  readonly stale: boolean;
  /** Total do recorte com os filtros, de `meta.total`; `null` quando o servidor não informou (nunca somado aqui). */
  readonly total: number | null;
};

export function emptyLegacyArchiveData(source: LegacyArchiveSource): LegacyArchiveData {
  return { records: [], nextCursor: null, source, stale: false, total: null };
}

// B-LEG-M11-08b — resumo do recorte (`GET /legacy-archive/summary?screen=`). Todo número da tela sai daqui ou do
// `meta.total` da lista (D-007). `people` só para o recorte de pessoas; `destination` e `accessByMonth` só com a permissão.
export type LegacyPeopleProfileGroup = {
  readonly company: string | null;
  readonly level: string | null;
  readonly name: string | null;
  readonly users: number;
};

export type LegacyPeopleAccessMonth = {
  readonly month: string;
  readonly users: number;
  readonly unidentifiedAccesses: number;
};

export type LegacyPeopleSummaryCounts = {
  readonly users: {
    readonly total: number;
    readonly test: number;
    readonly bySituation: Readonly<Record<LegacyUserSituation, number>>;
    readonly lastImportedAt: string | null;
  };
  readonly profiles: { readonly total: number };
  readonly byProfile: readonly LegacyPeopleProfileGroup[];
  readonly destination?: Readonly<Partial<Record<LegacyDestinationFilterValue, number>>>;
  readonly accessByMonth?: readonly LegacyPeopleAccessMonth[];
};

export type LegacyArchiveSummary = {
  readonly screen: string;
  readonly sources: readonly { readonly key: string; readonly total: number }[];
  readonly people?: LegacyPeopleSummaryCounts;
};

export type LegacyArchiveSummaryData = {
  readonly summary: LegacyArchiveSummary | null;
  readonly source: LegacyArchiveSource;
  readonly stale: boolean;
};

export function emptyLegacyArchiveSummaryData(source: LegacyArchiveSource): LegacyArchiveSummaryData {
  return { summary: null, source, stale: false };
}

/** Filtros de pessoas que o servidor aceita na lista (`situation`, perfil, `q`, `destination`, `access_month`). */
export type LegacyPeopleFilter = {
  readonly situation?: "ativo" | "inativo" | "apagado" | "oculto" | "inativo_ou_apagado";
  readonly profileCompany?: string;
  readonly profileLevel?: string;
  readonly q?: string;
  readonly destination?: readonly LegacyDestinationFilterValue[];
  readonly accessMonth?: string;
};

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
  readonly q?: string;
  /** `test` = só os registros de teste do sistema antigo (`record_class=test`). */
  readonly recordClass?: "test";
  readonly people?: LegacyPeopleFilter;
};

export type LegacyImportIssue = {
  readonly id: string;
  /**
   * B-GRV-CARGA-EXCLUIDOS F5 — ID OPACO do registro no arquivo (`LegacyImportIssueDto.archiveRecordId`), calculado no
   * servidor; `null` quando o fato está indisponível (nenhum registro único corresponde). É o único identificador que
   * a tela usa para "Abrir no arquivo" — a chave antiga nunca aparece e nenhuma associação por placa é feita aqui.
   */
  readonly archiveRecordId: string | null;
  readonly completion?: {
    readonly kind: "yard" | "user";
    readonly yardRef?: string;
    readonly yardName?: string;
    readonly label: string;
    readonly fields: readonly string[];
    readonly yardOptions?: readonly { readonly id: string; readonly name: string }[];
    readonly profileOptions?: readonly { readonly id: string; readonly name: string }[];
  };
  readonly importBatchId: string;
  readonly sourceTable: string;
  readonly issueCode: string;
  readonly severity: "blocking" | "review" | "info";
  readonly state: "open" | "resolved" | "accepted" | "promoted";
  readonly reason: string;
  readonly resolutionNote: string | null;
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
};

/**
 * B-GRV-CARGA-EXCLUIDOS F5 — resumo da área de espera, espelho de `LegacyImportIssueSummary` do servidor
 * (`legacy-import-issues.repository.ts`). Todo número dos cartões sai daqui (D-007); o servidor só o envia para ator
 * de alcance organizacional — sem a chave `summary` na resposta, nenhum total é desenhado nem somado na tela.
 * `lastLoad` nulo = números da última carga INDISPONÍVEIS (nunca zero, nunca inventado).
 */
export type LegacyImportIssueSummaryByCode = {
  readonly issueCode: string;
  readonly count: number;
};

export type LegacyImportIssueLastLoad = {
  readonly batchId: string;
  readonly processes: number;
  readonly waiting: number;
  readonly excluded: number;
};

export type LegacyImportIssueSummary = {
  readonly total: number;
  readonly byCode: readonly LegacyImportIssueSummaryByCode[];
  readonly unidentifiedVehicles: number;
  readonly lastLoad: LegacyImportIssueLastLoad | null;
};

/** O filtro de servidor que a lista aceita (F5: o cartão de motivo liga `issue_code`; nada é filtrado na tela). */
export type LegacyHoldsFilter = {
  readonly batchId?: string;
  readonly issueCode?: string;
  readonly origin?: "all" | "patios" | "usuarios" | "others";
  readonly situation?: "open" | "blocking" | "review" | "decided";
};

export type LegacyHoldsSource = "api" | "mock" | "fallback" | "forbidden";

export type LegacyHoldsData = {
  readonly issues: readonly LegacyImportIssue[];
  readonly summary: LegacyImportIssueSummary | null;
  readonly view?: Readonly<Record<"total" | "open" | "blocking" | "review" | "decided", number>>;
  readonly source: LegacyHoldsSource;
};

export function emptyLegacyHoldsData(source: LegacyHoldsSource): LegacyHoldsData {
  return { issues: [], summary: null, source };
}

/**
 * B-GRV-CARGA-EXCLUIDOS F5 — a tela (recorte) do arquivo a que uma tabela de origem pertence, pela mesma partição
 * que o servidor usa (`LEGACY_SCREEN_SOURCES`); `null` quando a origem não pertence a nenhuma tela — sem tela não há
 * leitura autorizada do registro e o vínculo "Abrir no arquivo" não aparece.
 */
export function legacyScreenOfSource(sourceTable: string): LegacyArchiveScreen | null {
  for (const screen of LEGACY_ARCHIVE_SCREENS) {
    if (LEGACY_SCREEN_SOURCES[screen].includes(sourceTable)) return screen;
  }
  return null;
}
