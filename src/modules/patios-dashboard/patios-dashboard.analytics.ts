import { IMPOUND_STATUSES, type ImpoundStatus } from "../impound/impound.types.js";
import type {
  AnalyticsFilterDescriptor,
  PatiosDashboardAnalyticsGroup,
  PatiosDashboardEntriesMonth,
} from "./patios-dashboard.types.js";
import { deriveCompetencia } from "../../config/business-time.js";
// versionado na ref do ERP (git ls-tree origin/main) — a transcrição abaixo usa o dump legado local e o §1 do
// plano. O sintético "S" do velho já é coberto pelos 5 indicadores do B-LEG-M13-06 (`indicators`); aqui entra o
// contrato de GRUPOS por situação, que o clique de cada grupo precisa abrir na lista paginada com a MESMA
// população (T-05/M-08). O mapeamento situação legada ↔ FSM definitivo é do M01-12/M14: até lá os rótulos abaixo
// são os estados FSM modernos (sem declaração de paridade numérica com as 9 situações legadas).

export const ANALYTICS_GROUP_TYPES = ["situation"] as const;
export type AnalyticsGroupType = (typeof ANALYTICS_GROUP_TYPES)[number];

// Rótulos PT-BR dos estados FSM (espelho de impound.dto.ts, que não está no PERMITIDO desta fatia).
export const SITUATION_GROUP_LABELS: Readonly<Record<ImpoundStatus, string>> = {
  IN_REMOVAL: "Em remoção",
  RECEPTION: "Recepção",
  ACTIVE_CUSTODY: "Custódia ativa",
  RELEASE_IN_PROGRESS: "Liberação em andamento",
  RELEASED_FOR_REPAIR: "Liberado para reparo",
  RELEASED: "Liberado",
  AUCTION_ELIGIBLE: "Elegível a leilão",
  AUCTION_PREP: "Em preparação de leilão",
  LOTTED: "Loteado",
  AUCTIONED: "Arrematado",
  AUCTION_CLOSED: "Leilão encerrado",
  DIRECT_RECYCLING: "Reciclagem direta",
  JUDICIAL_HOLD: "Bloqueio judicial",
  TRANSFERRED_OUT: "Transferido",
  RELEASED_BY_COURT: "Ordem judicial",
  CLOSED: "Encerrado",
  CANCELLED: "Anulado",
};

// Um grupo por situação FSM: partição exaustiva (nenhum processo fica sem grupo) e lossless na dimensão moderna.
// Chave estável para o deep link da lista (`?group=...`).
export type SituationGroupDefinition = {
  readonly key: string;
  readonly label: string;
  readonly status: ImpoundStatus;
};

export function situationGroupKeyOf(status: ImpoundStatus): string {
  return `situation:${status.toLowerCase()}`;
}

export const SITUATION_GROUP_DEFINITIONS: readonly SituationGroupDefinition[] = IMPOUND_STATUSES.map((status) => ({
  key: situationGroupKeyOf(status),
  label: SITUATION_GROUP_LABELS[status],
  status,
}));

const SITUATION_GROUP_BY_KEY = new Map<string, SituationGroupDefinition>(
  SITUATION_GROUP_DEFINITIONS.map((group) => [group.key, group]),
);

export function isAnalyticsGroupType(value: string): value is AnalyticsGroupType {
  return (ANALYTICS_GROUP_TYPES as readonly string[]).includes(value);
}

/** Statuses que a LISTA paginada deve aplicar quando o deep link manda `?group=<key>` (o MESMO predicado do grupo). */
export function situationStatusesForGroup(groupKey: string): readonly ImpoundStatus[] {
  return SITUATION_GROUP_BY_KEY.get(groupKey)?.status ? [SITUATION_GROUP_BY_KEY.get(groupKey)!.status] : [];
}

// As DUAS definições legadas de "em pátio" ficam preservadas e distintas (A-03): o cartão usa as 3 situações
// equivalentes do painel; a lista conserva o conjunto de 9. A equivalência legado→FSM é SINTÉTICA e identificada
// como tal (M01-12/M14 pendente) — nenhum rótulo de paridade fechada é declarado aqui.
export const EM_PATIO_DASHBOARD_STATUSES: readonly ImpoundStatus[] = [
  "ACTIVE_CUSTODY",
  "RELEASE_IN_PROGRESS",
  "AUCTION_ELIGIBLE",
] as const;

export const EM_PATIO_LIST_STATUSES: readonly ImpoundStatus[] = [
  "IN_REMOVAL",
  "RECEPTION",
  "ACTIVE_CUSTODY",
  "JUDICIAL_HOLD",
  "RELEASE_IN_PROGRESS",
  "RELEASED_FOR_REPAIR",
  "AUCTION_ELIGIBLE",
  "AUCTION_PREP",
  "LOTTED",
] as const;

export const RETIRED_STATUSES: readonly ImpoundStatus[] = [
  "RELEASED",
  "TRANSFERRED_OUT",
  "DIRECT_RECYCLING",
  "AUCTION_CLOSED",
] as const;

/**
 * Frações por grupo em basis points (1/100 de ponto percentual). A soma fecha exatamente em 10.000 para total > 0:
 * os grupos são arredondados na ordem e o último grupo com contagem positiva absorve o saldo. Grupo zero permanece 0;
 * total zero produz todos 0. `buildSituationGroups` usa SOMENTE esta alocação (R2-05).
 */
export function allocateAnalyticsGroupBasisPoints(counts: readonly number[], total: number): readonly number[] {
  const result = counts.map(() => 0);
  if (total <= 0) return result;
  let lastPositiveIndex = -1;
  for (let index = 0; index < counts.length; index += 1) {
    if (counts[index] > 0) lastPositiveIndex = index;
  }
  let assignedBasisPoints = 0;
  for (let index = 0; index < counts.length; index += 1) {
    if (counts[index] <= 0) continue;
    if (index === lastPositiveIndex) {
      const residualBasisPoints = 10_000 - assignedBasisPoints;
      result[index] = residualBasisPoints;
      continue;
    }
    result[index] = Math.round((counts[index] * 10000) / total);
    assignedBasisPoints += result[index];
  }
  return result;
}

function formatBasisPoints(basisPoints: number): string {
  const whole = Math.trunc(basisPoints / 100);
  const cents = String(Math.abs(basisPoints % 100)).padStart(2, "0");
  return `${whole}.${cents}`;
}

/** Descritor puro do deep link (T-05): o que a lista paginada consome é SÓ `group` + período/recorte do ator. */
export function buildAnalyticsGroupDescriptor(groupKey: string): AnalyticsFilterDescriptor {
  return { type: "situation", group: groupKey };
}

export function buildTwelveMonthKeys(now: Date): readonly string[] {
  const current = deriveCompetencia(now);
  const keys: string[] = [];
  let year = Number(current.slice(0, 4));
  let month = Number(current.slice(5, 7)) - 11;
  while (month < 1) {
    month += 12;
    year -= 1;
  }
  for (let index = 0; index < 12; index += 1) {
    keys.push(`${year}-${String(month).padStart(2, "0")}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return keys;
}

export function buildSituationGroups(
  countsByStatus: ReadonlyMap<ImpoundStatus, number>,
  total: number,
): readonly PatiosDashboardAnalyticsGroup[] {
  const counts = SITUATION_GROUP_DEFINITIONS.map((definition) => countsByStatus.get(definition.status) ?? 0);
  const basisPoints = allocateAnalyticsGroupBasisPoints(counts, total);
  return SITUATION_GROUP_DEFINITIONS.map((definition, index) => {
    return {
      key: definition.key,
      label: definition.label,
      count: counts[index],
      percent: formatBasisPoints(basisPoints[index]),
      total,
      filter: buildAnalyticsGroupDescriptor(definition.key),
    };
  });
}

export function buildTwelveMonthEntries(
  countsByMonth: ReadonlyMap<string, number>,
  now: Date,
): readonly PatiosDashboardEntriesMonth[] {
  return buildTwelveMonthKeys(now).map((month) => {
    const entriesForMonth = countsByMonth.get(month) ?? 0;
    return { month, entries: entriesForMonth };
  });
}

export function sumTwelveMonthEntries(countsByMonth: ReadonlyMap<string, number>, now: Date): number {
  return buildTwelveMonthKeys(now).reduce((sum, month) => sum + (countsByMonth.get(month) ?? 0), 0);
}
