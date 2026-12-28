import { apiRequest } from "../../services/api/client";
import type { AuditEventsApiContext } from "./audit-events.types";

// B-LEG-M13-07 (07b) — visão "Exclusões, estornos e cancelamentos" da Auditoria. Fonte: a MESMA rota
// GET /api/v1/audit-events, com eventClass=financial_adjustment (DTO próprio: sem tenant_id nem metadado).
// A impressão busca TODAS as páginas do filtro e confere a contagem antes de abrir (fail-closed).

export type FinancialAdjustment = {
  readonly id: string;
  readonly actorId: string;
  readonly actorLabel: string;
  readonly occurredAt: string;
  readonly description: string;
};

export type FinancialAdjustmentFilters = { readonly actorId: string; readonly from: string; readonly to: string };

export type FinancialAdjustmentPage = {
  readonly rows: readonly FinancialAdjustment[];
  readonly total: number | null;
  readonly nextOffset: number | null;
};

export type FetchFinancialPage = (offset: number, limit: number) => Promise<FinancialAdjustmentPage>;

export const PRINT_PAGE_LIMIT = 200; // teto do servidor

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// O dia escolhido é o dia civil de Brasília (sem horário de verão desde 2019), não o dia UTC.
export function auditDayBoundary(value: string, end: boolean): string {
  return DAY_RE.test(value) ? `${value}T${end ? "23:59:59.999" : "00:00:00.000"}-03:00` : value;
}
export function buildFinancialPath(filters: FinancialAdjustmentFilters, offset: number, limit: number): string {
  const query = new URLSearchParams({ eventClass: "financial_adjustment" });
  if (filters.actorId.trim()) query.set("actorId", filters.actorId.trim());
  if (DAY_RE.test(filters.from)) query.set("from", auditDayBoundary(filters.from, false));
  if (DAY_RE.test(filters.to)) query.set("to", auditDayBoundary(filters.to, true));
  query.set("limit", String(limit));
  if (offset > 0) query.set("offset", String(offset));
  return `/audit-events?${query.toString()}`;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

// Linha incompleta é descartada; a conferência de contagem então barra a impressão (nada some em silêncio).
export function adaptFinancialPage(payload: unknown): FinancialAdjustmentPage {
  const body = (payload ?? {}) as Record<string, unknown>;
  const rows: FinancialAdjustment[] = [];
  for (const raw of Array.isArray(body.data) ? body.data : []) {
    const row = (raw ?? {}) as Record<string, unknown>;
    const id = text(row.id);
    const actorId = text(row.actorId);
    const occurredAt = text(row.occurredAt);
    const description = text(row.description);
    if (!id || !actorId || !description || Number.isNaN(Date.parse(occurredAt))) continue;
    rows.push({ id, actorId, actorLabel: text(row.actorLabel) || "Usuário", occurredAt, description });
  }
  return {
    rows,
    total: Number.isInteger(body.total) ? (body.total as number) : null,
    nextOffset: Number.isInteger(body.nextOffset) ? (body.nextOffset as number) : null,
  };
}

export function financialPageFetcher(context: AuditEventsApiContext, filters: FinancialAdjustmentFilters): FetchFinancialPage {
  return async (offset, limit) => adaptFinancialPage(await apiRequest<unknown>(buildFinancialPath(filters, offset, limit), context));
}

export type PrintCollection =
  | { readonly ok: true; readonly rows: readonly FinancialAdjustment[] }
  | { readonly ok: false; readonly reason: string };

const CHANGED = "Os registros mudaram durante a busca ou vieram incompletos. Nada foi impresso; tente de novo.";

export async function collectFinancialAdjustments(fetchPage: FetchFinancialPage): Promise<PrintCollection> {
  const byId = new Map<string, FinancialAdjustment>();
  let offset = 0;
  let total: number | null = null;
  for (;;) {
    let page: FinancialAdjustmentPage;
    try {
      page = await fetchPage(offset, PRINT_PAGE_LIMIT);
    } catch {
      return { ok: false, reason: "Não foi possível buscar todos os registros do filtro. Nada foi impresso; tente de novo." };
    }
    if (page.total === null || (total !== null && page.total !== total)) return { ok: false, reason: CHANGED };
    total = page.total;
    for (const row of page.rows) byId.set(row.id, row);
    if (page.nextOffset === null) break;
    if (page.nextOffset <= offset) return { ok: false, reason: CHANGED };
    offset = page.nextOffset;
  }
  if (byId.size !== total) return { ok: false, reason: CHANGED };
  if (total === 0) return { ok: false, reason: "Não há registros no filtro escolhido para imprimir." };
  return { ok: true, rows: [...byId.values()] };
}

export type CollaboratorGroup = { readonly actorId: string; readonly name: string; readonly rows: readonly FinancialAdjustment[] };

// Agrupa pela pessoa (identificador), nunca pelo rótulo: duas pessoas sem nome não viram uma só.
export function groupByCollaborator(rows: readonly FinancialAdjustment[]): readonly CollaboratorGroup[] {
  const byActor = new Map<string, FinancialAdjustment[]>();
  for (const row of rows) byActor.set(row.actorId, [...(byActor.get(row.actorId) ?? []), row]);
  const groups = [...byActor.entries()]
    .map(([actorId, list]) => ({
      actorId,
      name: list[0].actorLabel,
      rows: [...list].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.id.localeCompare(b.id)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.actorId.localeCompare(b.actorId));
  return groups.map((group, index) => {
    const same = groups.filter((other) => other.name === group.name);
    if (same.length === 1) return group;
    return { ...group, name: `${group.name} (${groups.slice(0, index + 1).filter((other) => other.name === group.name).length})` };
  });
}

const DATE_FORMAT = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });
const TIME_FORMAT = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hour12: false });

export const formatAdjustmentDate = (iso: string): string => DATE_FORMAT.format(new Date(iso));
export const formatAdjustmentTime = (iso: string): string => TIME_FORMAT.format(new Date(iso));

const day = (iso: string): string => iso.split("-").reverse().join("/");

export function describePeriod(from: string, to: string): string {
  if (from && to) return from === to ? day(from) : `de ${day(from)} a ${day(to)}`;
  if (from) return `a partir de ${day(from)}`;
  if (to) return `até ${day(to)}`;
  return "todo o período registrado";
}

export const countLabel = (count: number): string => (count === 1 ? "1 registro" : `${count.toLocaleString("pt-BR")} registros`);
