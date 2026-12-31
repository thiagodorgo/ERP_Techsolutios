import { isMockMode } from "../../config/env";
import { apiRequest } from "../../services/api/client";
import type { CollectionInstruments } from "./collection-instruments";
import type { ChecklistApiContext } from "./types";

// Painel da aba Vistorias (contrato `contrato-painel-vistorias-2912`): uma leitura para os blocos, gráficos e lista, e o
// detalhe só quando a linha abre. Alcance, organização, pátio e placa são decididos pelo servidor; a tela só mostra.

export type OverviewStatus = "pending" | "in_progress" | "completed" | "divergent";

export type OverviewItem = {
  readonly runId: string;
  readonly workOrderId: string | null;
  readonly workOrderCode: string | null;
  readonly checklistName: string;
  readonly type: string;
  readonly technicianName: string | null;
  readonly yardName: string | null;
  readonly answered: number;
  readonly total: number;
  readonly status: OverviewStatus;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
};

export type Overview = {
  readonly counters: { readonly inProgress: number; readonly pending: number; readonly completedToday: number; readonly withDivergence: number };
  readonly completedLast7Days: readonly { readonly date: string; readonly total: number }[];
  readonly byType: readonly { readonly type: string; readonly label: string; readonly total: number }[];
  readonly items: readonly OverviewItem[];
  readonly nextCursor: string | null;
  readonly generatedAt: string;
};

export type OverviewPhoto = {
  readonly id: string;
  readonly label: string;
  readonly stage: "before" | "after" | null;
  readonly status: "available" | "missing";
  readonly takenAt: string | null;
};

export type RunOverview = {
  readonly collectionInstruments?: CollectionInstruments;
  readonly runId: string;
  readonly vehicle: { readonly plate: string | null; readonly model: string | null; readonly color: string | null } | null;
  readonly answered: number;
  readonly total: number;
  readonly damages: number | null;
  readonly signature: "done" | "missing" | "not_required";
  readonly signatureRefused?: boolean;
  readonly photos: readonly OverviewPhoto[];
  readonly canOpen: boolean;
  readonly canPrint?: boolean;
  readonly workOrderId: string | null;
  /** O processo da vistoria de pátio, para quem consulta a custódia. */
  readonly processId?: string | null;
};

export type OverviewQuery = {
  readonly range?: "today" | "7d";
  readonly status?: OverviewStatus;
  readonly type?: string;
  /** Dia de São Paulo (AAAA-MM-DD): só as concluídas naquele dia. */
  readonly date?: string;
  readonly search?: string;
  readonly cursor?: string;
  readonly limit?: number;
};

const EMPTY: Overview = {
  counters: { inProgress: 0, pending: 0, completedToday: 0, withDivergence: 0 },
  completedLast7Days: [],
  byType: [],
  items: [],
  nextCursor: null,
  generatedAt: new Date(0).toISOString(),
};

export async function getChecklistOverview(context: ChecklistApiContext, query: OverviewQuery = {}): Promise<Overview> {
  if (isMockMode()) return { ...EMPTY, generatedAt: new Date().toISOString() };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
  const search = params.toString();
  const response = await apiRequest<{ data: Overview }>(`/checklist-runs/overview${search ? `?${search}` : ""}`, apiOptions(context));
  return response.data;
}

export async function getRunOverview(context: ChecklistApiContext, runId: string): Promise<RunOverview> {
  if (isMockMode()) throw new Error("Detalhe indisponível no modo de demonstração.");
  const response = await apiRequest<{ data: RunOverview }>(`/checklist-runs/${encodeURIComponent(runId)}/overview`, apiOptions(context));
  return response.data;
}

export function apiOptions(context: ChecklistApiContext) {
  return { token: context.token, tenantId: context.tenantId, branchId: context.branchId, role: context.role, permissions: context.permissions };
}

const SAO_PAULO = "America/Sao_Paulo";

/** O dia de São Paulo (AAAA-MM-DD) de um instante. */
export function saoPauloDay(value: Date | string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: SAO_PAULO, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

export function weekdayLabel(date: string, today: string): string {
  if (date === today) return "hoje";
  const [year, month, day] = date.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay()]!;
}

export const shortDay = (date: string) => date.split("-").reverse().slice(0, 2).join("/");

/** Hora de São Paulo; de outro dia, com o dia junto. Sem início, "—". */
export function startLabel(startedAt: string | null, today: string): string {
  if (!startedAt || Number.isNaN(Date.parse(startedAt))) return "—";
  const time = new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO, hour: "2-digit", minute: "2-digit" }).format(new Date(startedAt));
  const day = saoPauloDay(startedAt);
  return day === today ? time : `${shortDay(day)} ${time}`;
}

export const itemLabel = (item: Pick<OverviewItem, "workOrderCode" | "checklistName">) =>
  item.workOrderCode ? `${item.workOrderCode} · ${item.checklistName}` : item.checklistName;
