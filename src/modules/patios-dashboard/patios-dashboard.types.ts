import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { NotificationKind } from "../impound/impound.notifications.types.js";
import { IMPOUND_STATUSES, type ImpoundStatus } from "../impound/impound.types.js";
import { deriveBusinessDate, deriveCompetencia } from "../../config/business-time.js";

// Ω5P PR-20 — painel gerencial (dashboard consolidado) dos Pátios de Recolhimento. SÓ leitura/agregação sobre as
// fontes de verdade já existentes (OccupancyService/YardSpot para I1, ProcessNotification para I6,
// SettlementAllocation para I7) — nunca uma 2ª fonte de verdade. impound:read (reuso, sem permissão nova).
export type PatiosDashboardActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Buckets de fase — mapeamento dos 14 status da FSM (impound.types.ts) em 5 grupos de negócio (recon §a).
export const PROCESS_PHASE_BUCKETS = ["RECEPTION", "CUSTODY", "RELEASE", "AUCTION", "CLOSED"] as const;
export type ProcessPhaseBucket = (typeof PROCESS_PHASE_BUCKETS)[number];

export const PHASE_BUCKET_BY_STATUS: Readonly<Record<ImpoundStatus, ProcessPhaseBucket>> = {
  IN_REMOVAL: "RECEPTION",
  RECEPTION: "RECEPTION",
  ACTIVE_CUSTODY: "CUSTODY",
  JUDICIAL_HOLD: "CUSTODY",
  RELEASE_IN_PROGRESS: "RELEASE",
  RELEASED_FOR_REPAIR: "RELEASE",
  AUCTION_ELIGIBLE: "AUCTION",
  AUCTION_PREP: "AUCTION",
  LOTTED: "AUCTION",
  AUCTIONED: "AUCTION",
  RELEASED: "CLOSED",
  AUCTION_CLOSED: "CLOSED",
  DIRECT_RECYCLING: "CLOSED",
  TRANSFERRED_OUT: "CLOSED",
  // B-LEG-M01-01b — saída por ordem judicial encerra a custódia (bucket CLOSED).
  RELEASED_BY_COURT: "CLOSED",
  CLOSED: "CLOSED",
  CANCELLED: "CLOSED",
};

// Belt-and-suspenders: todo status da FSM tem bucket (falha em tempo de build/teste se um status novo esquecer o
// mapeamento — nunca um processo "sem fase" no painel).
IMPOUND_STATUSES.forEach((status) => {
  if (!(status in PHASE_BUCKET_BY_STATUS)) {
    throw new Error(`patios-dashboard: status ${status} sem bucket de fase mapeado.`);
  }
});

export type ProcessesByPhase = Readonly<Record<ProcessPhaseBucket, number>>;

export function emptyProcessesByPhase(): Record<ProcessPhaseBucket, number> {
  return PROCESS_PHASE_BUCKETS.reduce((accumulator, bucket) => {
    accumulator[bucket] = 0;
    return accumulator;
  }, {} as Record<ProcessPhaseBucket, number>);
}

/** C-28 — "ativo" tem uma definição só: o que não está na fase encerrada. */
export function countActiveProcesses(processesByPhase: ProcessesByPhase): number {
  return PROCESS_PHASE_BUCKETS.reduce((total, bucket) => (bucket === "CLOSED" ? total : total + processesByPhase[bucket]), 0);
}

export type YardOccupancySummary = {
  readonly yardId: string;
  readonly yardName: string;
  readonly totalSpots: number;
  readonly occupiedSpots: number;
  readonly freeSpots: number;
  readonly blockedSpots: number;
};

export type AuctionRevenueByBeneficiary = {
  readonly beneficiaryKind: string;
  readonly totalAmount: string; // Decimal(12,2) string — dinheiro nunca float (invariante da casa)
};

export type AuctionRevenueSummary = {
  readonly currentMonthTotal: string;
  readonly grandTotal: string;
  readonly byBeneficiary: readonly AuctionRevenueByBeneficiary[];
};

export type DeadlineAlert = {
  readonly processId: string;
  readonly kind: NotificationKind;
  readonly dueAt: string; // ISO
};

export type PatiosDashboardSummary = {
  readonly occupancy: readonly YardOccupancySummary[];
  readonly totalProcesses: number;
  /** Processos com o veículo ainda em custódia: todos menos a fase CLOSED (C-28). */
  readonly activeProcesses: number;
  readonly processesByPhase: ProcessesByPhase;
  readonly overdueNotifications: number;
  readonly releaseQueueDepth: number;
  readonly openLots: number;
  readonly auctionRevenue: AuctionRevenueSummary;
  readonly deadlineAlerts: readonly DeadlineAlert[];
  /**
   * B-LEG-M13-06 (fatia 06a) — bloco presente SOMENTE quando a chamada traz o período (`startDate`+`endDate`).
   * Sem período o painel devolve exatamente o JSON de hoje (estado ATUAL), sem esta chave — nunca `undefined`
   * serializado, para não mudar o contrato vigente (T-11).
   */
  readonly statistics?: PatiosStatistics;
};

export type PatiosDashboardSummaryInput = {
  readonly tenantId: string;
  /** Fixed reference time so "current month" / "overdue" / "deadline alerts" are deterministic. */
  readonly now: Date;
  /** Ausentes = organização inteira; presentes (inclusive vazios) = recorte autoritativo do ator. */
  readonly allowedYardIds?: readonly string[];
  readonly allowedBranchIds?: readonly string[];
  readonly allowedProfileIds?: readonly string[];
};

export class PatiosDashboardError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "PatiosDashboardError";
  }
}

// ── B-LEG-M13-06 (fatia 06a) — estatísticas por período (paridade mínima com relatorioEstatisticas.php) ──────
// D-MIG-PARIDADE-MINIMA: os 5 indicadores do velho (Apreendidos, Liberados, Renajud, Furto/Roubo, Pendências)
// com quantidade e percentual sobre o total de apreendidos, mais a lista analítica e a série mensal do gráfico.
// Nenhum card nasce desativado: `process_legal_restrictions` está na main desde o #771 (B-LEG-M01-04a), então os
// três indicadores de restrição contam dado real e devolvem zero honesto (Emenda 2/3; D-007: nunca inventa número).
export const STATISTIC_INDICATOR_KEYS = ["apprehended", "released", "renajud", "theft", "financial_pending"] as const;
export type StatisticIndicatorKey = (typeof STATISTIC_INDICATOR_KEYS)[number];

// Rótulos de negócio (§B3: a tela nunca mostra termo técnico). M33 mede o literal de `financial_pending`.
export const STATISTIC_INDICATOR_LABELS: Readonly<Record<StatisticIndicatorKey, string>> = {
  apprehended: "Apreendidos",
  released: "Liberados",
  renajud: "Renajud",
  theft: "Furto/Roubo",
  financial_pending: "Pendências Financeiras",
};

export type StatisticIndicator = {
  readonly key: StatisticIndicatorKey;
  readonly label: string;
  readonly count: number;
  /** "12.50" (2 casas) ou `null` quando a base (apreendidos do período) é zero — a UI mostra "—". */
  readonly percent: string | null;
  readonly enabled: boolean;
};

// As 10 colunas analíticas do velho (Placa, Entrada, Saída, Débitos, Bloqueio, Qnt.Autos, Furto/Roubo, Situação,
// Tipo Veículo, Motivo da Remoção) + as três marcas de restrição usadas pelo filtro dos cards (Emenda 3 §E3.2).
export type StatisticRow = {
  readonly processId: string;
  readonly plate: string;
  /** "YYYY-MM-DD" em UTC (a mesma janela meio-aberta UTC do período); `null` quando o processo não tem entrada. */
  readonly entryDate: string | null;
  readonly exitDate: string | null;
  /** Decimal em string com 2 casas — dinheiro nunca float (invariante da casa). */
  readonly debts: string;
  readonly blockCode: string | null;
  readonly autoCount: number | null;
  readonly theftFlag: boolean;
  readonly renajudFlag: boolean;
  readonly financingFlag: boolean;
  readonly status: string;
  readonly vehicleType: string | null;
  readonly removalReason: string | null;
};

/** Série do gráfico de entradas × liberações por mês (T-19; decisão do dono = opção (a), Emenda 1 §E5). */
export type StatisticsMonthPoint = {
  readonly month: string; // "YYYY-MM"
  readonly entries: number;
  readonly releases: number;
};

export type PatiosStatistics = {
  readonly periodStart: string; // "YYYY-MM-DD"
  readonly periodEnd: string;
  readonly indicators: readonly StatisticIndicator[];
  readonly analyticalList: readonly StatisticRow[];
  readonly monthlySeries: readonly StatisticsMonthPoint[];
  /**
   * B-LEG-M01-11 (fatia 11a) — grupos 047 por situação, presentes SOMENTE quando a chamada traz `type=situation`
   * (contrato de clique). Ausente no painel de hoje e na estatística M13-06 sem tipo: contrato vigente intacto.
   */
  readonly groups?: readonly PatiosDashboardAnalyticsGroup[];
  /** Os quatro indicadores do dashboard antigo (patio-demais-001) — presentes com `type=situation`. */
  readonly legacyCards?: PatiosDashboardLegacyCards;
  /** 12 buckets cronológicos reais de entradas (janela móvel de 12 meses até hoje) — com `type=situation`. */
  readonly twelveMonthEntries?: readonly PatiosDashboardEntriesMonth[];
};

/** Período pedido pelo cliente (datas "YYYY-MM-DD", já validadas na fronteira HTTP). */
export type PatiosDashboardPeriodInput = {
  readonly startDate: string;
  readonly endDate: string;
};

/**
 * Janela do período resolvida UMA vez no serviço: `start` = startDate 00:00 UTC, `endExclusive` = (endDate + 1 dia)
 * 00:00 UTC (janela meio-aberta) e `cutoff` = min(endExclusive, now) — o "fim do período" da Q-M13-06-1 (Emenda 3
 * §E3.1). Leitura declarada (§A6): o plano não fixa fuso; UTC é o fuso em que o período é interpretado.
 */
export type PatiosStatisticsInput = PatiosDashboardPeriodInput & {
  readonly tenantId: string;
  readonly start: Date;
  readonly endExclusive: Date;
  readonly cutoff: Date;
  /** Card clicado: a lista analítica devolve só os processos daquele indicador (§A3). Ausente = coorte do período. */
  readonly indicator?: StatisticIndicatorKey;
  /** M05/M08-T-impl: grupos 047 pedidos (`"situation"`). */
  readonly analyticsType?: "situation";
  /** Relógio de referência dos quatro indicadores legados e da janela móvel de 12 meses. */
  readonly analyticsNow?: Date;
  /** Escopo do ator: pátios autorizados (ausente = organização inteira). */
  readonly allowedYardIds?: readonly string[];
  /** Escopo do ator: setores/filiais autorizados (ausente = organização inteira). */
  readonly allowedBranchIds?: readonly string[];
  /** Escopo do ator: autoridades/perfis autorizados (ausente = organização inteira). */
  readonly allowedProfileIds?: readonly string[];
  /** Pátio solicitado na query (`yardId`): estreitamento ADICIONAL depois do recorte do ator. */
  readonly requestedYardId?: string;
};

/** B-LEG-M01-11 (11a) — descritor do filtro de grupo que a LISTA paginada consome para abrir a MESMA população. */
export type AnalyticsFilterDescriptor = {
  readonly type: "situation";
  readonly group: string;
};

export type PatiosDashboardAnalyticsGroup = {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  /** "12.50" com 2 casas; base zero = "0.00" — nunca NaN. */
  readonly percent: string;
  readonly total: number;
  readonly filter: AnalyticsFilterDescriptor;
};

export type PatiosDashboardLegacyCards = {
  /** Entradas na janela móvel dos últimos 12 meses até `analyticsNow` (patio-demais-001). */
  readonly totalEntries12m: number;
  /** Entradas no mês corrente de `analyticsNow`. */
  readonly currentMonthEntries: number;
  /** Em pátio: as 3 situações equivalentes do cartão legado {5,9,7}. */
  readonly inYard: number;
  /** Retirados: saída física consumada (posição por estado, sem status=CLOSED isolado). */
  readonly retired: number;
};

export type PatiosDashboardEntriesMonth = {
  readonly month: string; // "YYYY-MM"
  readonly entries: number;
};
/** Metadado de auditoria da exportação (§2.8 allowlist: sem processId, sem placa, sem dado pessoal). */
export type StatisticsExportRecord = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly metadata: {
    readonly format: string;
    readonly record_count: number;
    readonly period_start: string;
    readonly period_end: string;
    readonly indicator: string | null;
  };
};

/**
 * Percentual do indicador = quantidade × 100 / total de apreendidos, com 2 casas (A2). Base zero ⇒ `null` (a UI
 * mostra "—"), NUNCA "0.00" — o velho mostrava 100% com zero apreendidos; o ERP corrige. Aritmética em pontos
 * básicos inteiros (sem float): o resultado é montado por inteiro/centésimos.
 */
export function formatIndicatorPercent(numerator: number, denominator: number): string | null {
  const basisPoints = denominator === 0 ? null : Math.round((numerator * 10000) / denominator);
  if (basisPoints === null) return null;
  const whole = Math.trunc(basisPoints / 100);
  const cents = String(Math.abs(basisPoints % 100)).padStart(2, "0");
  return `${whole}.${cents}`;
}

/** "YYYY-MM-DD" (fuso de negócio) de um instante; `null` passa adiante. */
export function toStatisticDate(value: Date | null | undefined): string | null {
  return value ? deriveBusinessDate(value) : null;
}

/** "YYYY-MM" (fuso de negócio) de um instante — chave da série mensal do gráfico. */
export function monthKeyOf(value: Date): string {
  return deriveCompetencia(value);
}

/** Meses do período, inclusivos, na ordem (a série do gráfico não inventa mês sem dado: o mês existe e vale 0). */
export function statisticsMonthKeys(startDate: string, endDate: string): string[] {
  const keys: string[] = [];
  let year = Number(startDate.slice(0, 4));
  let month = Number(startDate.slice(5, 7));
  const last = `${endDate.slice(0, 4)}-${endDate.slice(5, 7)}`;
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    keys.push(key);
    if (key === last) break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return keys;
}

/**
 * Os 5 indicadores na ordem canônica, com rótulo de negócio, percentual sobre o total de apreendidos (A2) e
 * `enabled: true` — desde o #771 (`ProcessLegalRestriction` na main) nenhum card nasce desativado (Emenda 2/3).
 */
export function buildStatisticIndicators(
  counts: Readonly<Record<StatisticIndicatorKey, number>>,
): readonly StatisticIndicator[] {
  const denominator = counts.apprehended;
  return STATISTIC_INDICATOR_KEYS.map((key) => ({
    key,
    label: STATISTIC_INDICATOR_LABELS[key],
    count: counts[key],
    percent: formatIndicatorPercent(counts[key], denominator),
    enabled: true,
  }));
}
