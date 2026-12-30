import { deriveBusinessDate, parseBusinessDate } from "../../config/business-time.js";
import { yardProcessInScope, type YardProcessLocation, type YardProcessScopeFilter } from "../impound/impound.checklist-link.repository.js";
import {
  matchesAssignedToActor,
  type WorkOrderAssignedToActorScope,
  type WorkOrderYardReadScope,
} from "../work-orders/work-order.types.js";
import type { ChecklistRunStatus, ChecklistType } from "./checklist.types.js";

// Painel de vistorias — o vocabulário e as regras puras das duas leituras. O repositório em memória e o Prisma usam as
// mesmas daqui; o que o Prisma precisa dizer em SQL (alcance e recorte da lista) tem o gêmeo conferido no teste -db.

export const OVERVIEW_STATUSES = ["pending", "in_progress", "completed", "divergent"] as const;
export type OverviewStatus = (typeof OVERVIEW_STATUSES)[number];
export type OverviewRange = "today" | "7d";

/** Só estados que já existem; `cancelled` fica fora de propósito: não aparece nem conta. */
export type OverviewRunStatus = Exclude<ChecklistRunStatus, "cancelled">;
const ITEM_STATUS = {
  in_progress: "in_progress",
  pending_acknowledgement: "pending",
  completed: "completed",
  completed_with_divergence: "divergent",
} as const satisfies Record<OverviewRunStatus, OverviewStatus>;

export const OVERVIEW_OPEN_STATUSES: readonly OverviewRunStatus[] = ["in_progress", "pending_acknowledgement"];
export const OVERVIEW_CONCLUDED_STATUSES: readonly OverviewRunStatus[] = ["completed", "completed_with_divergence"];

/** `completed` no filtro traz TODAS as concluídas: o bloco "Concluídas hoje" tem de ser igual à lista que ele abre. */
const STATUS_FILTER: Record<OverviewStatus, readonly OverviewRunStatus[]> = {
  in_progress: ["in_progress"],
  pending: ["pending_acknowledgement"],
  completed: OVERVIEW_CONCLUDED_STATUSES,
  divergent: ["completed_with_divergence"],
};

export function isOverviewRunStatus(status: string): status is OverviewRunStatus {
  return Object.hasOwn(ITEM_STATUS, status);
}

export function toOverviewStatus(status: OverviewRunStatus): OverviewStatus {
  return ITEM_STATUS[status];
}

export const OVERVIEW_TYPE_LABELS: Record<ChecklistType, string> = {
  towing_collection: "Guincho — Coleta",
  towing_delivery: "Guincho — Entrega",
  technical_evidence: "Evidência técnica",
  custom: "Personalizado",
};

export type OverviewCursor = { readonly sortMicros: string; readonly runId: string };

export type OverviewQuery = {
  readonly range: OverviewRange;
  readonly limit: number;
  readonly status?: OverviewStatus;
  readonly date?: string;
  readonly type?: ChecklistType;
  readonly yardId?: string;
  readonly technicianId?: string;
  readonly search?: string;
  readonly cursor?: OverviewCursor;
};

/** O que a pessoa alcança. Cada recorte ausente = sem aquele recorte; quem o resolve são as mesmas funções das outras listas. */
export type OverviewScope = {
  readonly actorUserId: string;
  /** Técnico de campo: só as próprias. */
  readonly field?: WorkOrderAssignedToActorScope;
  /** Quem não vê a empresa inteira: OS dos pátios dele e as atribuídas a ele. */
  readonly yardRead?: WorkOrderYardReadScope;
  /** Recorte da custódia; ausente = organização inteira. */
  readonly custody?: YardProcessScopeFilter;
  readonly plateOnWorkOrder: boolean;
  readonly plateOnCustody: boolean;
};

export type OverviewSubject = "work_order" | "custody" | "standalone";

/** Uma vistoria com o que o painel precisa para recortar, filtrar e mostrar. `plate` só sai do servidor por `visiblePlate`. */
export type OverviewRow = {
  readonly runId: string;
  readonly templateId: string;
  readonly checklistName: string;
  readonly type: ChecklistType;
  readonly status: OverviewRunStatus;
  readonly startedAt: Date;
  readonly completedAt?: Date;
  readonly startedBy?: string;
  readonly completedBy?: string;
  readonly subject: OverviewSubject;
  readonly workOrderId?: string;
  readonly workOrderCode?: string;
  readonly assignedOperatorId?: string;
  readonly custodyLocation?: YardProcessLocation;
  readonly yardId?: string;
  readonly yardName?: string;
  readonly technicianIds: readonly string[];
  readonly technicianName?: string;
  readonly plate?: string;
};

export type OverviewPageRow = Pick<
  OverviewRow,
  "runId" | "checklistName" | "type" | "status" | "startedAt" | "completedAt" | "workOrderId" | "workOrderCode" | "yardName" | "technicianName"
> & { readonly answered: number; readonly total: number; readonly sortMicros: string };

/** As contagens por tipo, situação e dia da conclusão (nulo nas abertas). Contadores, gráfico e tipos saem todos daqui. */
export type OverviewCubeCell = {
  readonly type: ChecklistType;
  readonly status: OverviewRunStatus;
  readonly day: string | null;
  readonly total: number;
};

export type OverviewVehicle = { readonly plate: string | null; readonly model: string | null; readonly color: string | null };

export type OverviewDetailRow = Pick<
  OverviewRow,
  "runId" | "subject" | "checklistName" | "type" | "status" | "startedAt" | "completedAt" | "workOrderId" | "workOrderCode" | "yardId" | "yardName" | "technicianName"
> & {
  /** O processo de custódia da vistoria de pátio. */
  readonly processId?: string;
  readonly serviceDetails?: Readonly<Record<string, unknown>>;
  readonly custodyVehicle?: { readonly plate?: string; readonly brand?: string; readonly model?: string; readonly color?: string };
};

export interface ChecklistOverviewRepository {
  readCube(tenantId: string, scope: OverviewScope, query: OverviewQuery, window: OverviewWindow): Promise<readonly OverviewCubeCell[]>;
  /** Até `limit + 1` linhas: a excedente só diz que há próxima página. */
  readPage(tenantId: string, scope: OverviewScope, query: OverviewQuery, window: OverviewWindow): Promise<readonly OverviewPageRow[]>;
  /** A vistoria, só se a pessoa a alcança. */
  findVisible(tenantId: string, scope: OverviewScope, runId: string): Promise<OverviewDetailRow | undefined>;
}

// ── Dias ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const HALF_DAY_MS = 12 * 60 * 60 * 1000;
export const OVERVIEW_DAYS = 7;

/** Os 7 dias de São Paulo que terminam hoje, do mais antigo ao mais novo, e os instantes que os limitam. */
export type OverviewWindow = { readonly days: readonly string[]; readonly today: string };

export function overviewWindow(now: Date): OverviewWindow {
  const today = deriveBusinessDate(now);
  const days = Array.from({ length: OVERVIEW_DAYS }, (_, index) => shiftBusinessDay(today, index - (OVERVIEW_DAYS - 1)));
  return { days, today };
}

/** Pelo meio-dia, para a soma de dias não escorregar se o horário de verão voltar. */
export function shiftBusinessDay(day: string, amount: number): string {
  return deriveBusinessDate(new Date(parseBusinessDate(day).getTime() + HALF_DAY_MS + amount * 2 * HALF_DAY_MS));
}

export function businessDayStart(day: string): Date {
  return parseBusinessDate(day);
}

/** Os dias de conclusão que a lista mostra: o dia pedido, se estiver no período; senão o período. */
export function listedDays(query: Pick<OverviewQuery, "range" | "date">, window: OverviewWindow): readonly string[] {
  const inRange = query.range === "today" ? [window.today] : window.days;
  return query.date === undefined ? inRange : inRange.filter((day) => day === query.date);
}

/** As situações que a lista mostra. Um dia escolhido só tem concluídas. */
export function listedStatuses(query: Pick<OverviewQuery, "status" | "date">): readonly OverviewRunStatus[] {
  const statuses = query.status ? STATUS_FILTER[query.status] : [...OVERVIEW_OPEN_STATUSES, ...OVERVIEW_CONCLUDED_STATUSES];
  return query.date === undefined ? statuses : statuses.filter((status) => OVERVIEW_CONCLUDED_STATUSES.includes(status));
}

// ── Contadores, gráfico e tipos ─────────────────────────────────────────────────────────────────────────────────────

export type OverviewFacets = {
  readonly counters: { readonly inProgress: number; readonly pending: number; readonly completedToday: number; readonly withDivergence: number };
  readonly completedLast7Days: readonly { readonly date: string; readonly total: number }[];
  readonly byType: readonly { readonly type: ChecklistType; readonly label: string; readonly total: number }[];
};

/**
 * Cada número é o tamanho da lista que ele abre: a célula passa pelo MESMO `listedDays`/`listedStatuses` que recorta a
 * lista, trocando só a situação, o período ou o tipo que o bloco representa.
 */
export function facetsFromCube(cube: readonly OverviewCubeCell[], query: OverviewQuery, window: OverviewWindow): OverviewFacets {
  const count = (filter: Pick<OverviewQuery, "range" | "date" | "status" | "type">): number => {
    const days = listedDays(filter, window);
    const statuses = listedStatuses(filter);
    return cube
      .filter((cell) => filter.type === undefined || cell.type === filter.type)
      .filter((cell) => statuses.includes(cell.status) && (cell.day === null || days.includes(cell.day)))
      .reduce((sum, cell) => sum + cell.total, 0);
  };
  const { range, type } = query;
  return {
    counters: {
      inProgress: count({ range, type, status: "in_progress" }),
      pending: count({ range, type, status: "pending" }),
      completedToday: count({ range: "today", type, status: "completed" }),
      withDivergence: count({ range, type, status: "divergent" }),
    },
    completedLast7Days: window.days.map((date) => ({ date, total: count({ range: "7d", type, date }) })),
    byType: (Object.keys(OVERVIEW_TYPE_LABELS) as ChecklistType[])
      .map((key) => ({ type: key, label: OVERVIEW_TYPE_LABELS[key], total: count({ range, date: query.date, status: query.status, type: key }) }))
      .filter((entry) => entry.total > 0),
  };
}

// ── Alcance ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** O gêmeo em SQL é `visibleSql` (checklist-overview-prisma.repository.ts). Na dúvida, não aparece. */
export function overviewRowVisible(row: OverviewRow, scope: OverviewScope): boolean {
  const own = row.startedBy === scope.actorUserId || row.completedBy === scope.actorUserId;
  if (row.subject === "work_order") {
    if (scope.field && !matchesAssignedToActor(row, scope.field)) return false;
    if (!scope.yardRead) return true;
    const inYard = row.yardId !== undefined && scope.yardRead.yardIds.includes(row.yardId);
    return inYard || matchesAssignedToActor(row, scope.yardRead.assignedToActor);
  }
  if (row.subject === "custody") {
    if (!row.custodyLocation || !yardProcessInScope(row.custodyLocation, scope.custody)) return false;
    return scope.field ? own : true;
  }
  // Avulsa: não tem OS nem pátio. A empresa inteira vê; quem é de pátio, só a que ele mesmo fez; o técnico não lê avulsa hoje.
  if (scope.field) return false;
  return scope.yardRead ? own : true;
}

export function visiblePlate(subject: OverviewSubject, plate: string | undefined, scope: OverviewScope): string | null {
  const allowed = subject === "work_order" ? scope.plateOnWorkOrder : subject === "custody" && scope.plateOnCustody;
  return allowed ? plate?.trim() || null : null;
}

/** A placa como se procura: maiúsculas, sem traço nem espaço. */
export function foldPlate(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
