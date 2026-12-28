import { isMockMode } from "../../config/env";
import { ApiError, apiRequest } from "../../services/api/client";
import { auditDayBoundary } from "./financial-adjustments";
import { adaptAuditEvents } from "./audit-events.adapter";
import type { AuditEventsApiContext, AuditEventsData, AuditEventsQuery } from "./audit-events.types";
import { emptyAuditEvents } from "./audit-events.types";

// PR-SCALE-3 + Ω4C PR-11 — service frontend do agregado GET /api/v1/audit-events (gate backend `audit.read`).
// D-Ω4C-AUD-FILTERS: passa filtros server-side (ação/ator/período) + paginação (limit/offset) e lê o
// `nextOffset` do envelope para o "Carregar mais". D-007: modo mock → lista VAZIA (nada fabricado); 403 →
// lista vazia + `forbidden:true`; qualquer outro erro (5xx/rede) → lista vazia + `source:"fallback"`.

export async function getAuditEvents(
  context: AuditEventsApiContext,
  params: AuditEventsQuery = {},
): Promise<AuditEventsData> {
  // D-007: sem evento fabricado em modo mock — a UI mostra o estado vazio honesto.
  if (isMockMode()) return emptyAuditEvents("mock");

  try {
    const payload = await apiRequest<{ data: unknown; nextOffset?: number }>(`/audit-events${buildQuery(params)}`, context);
    return {
      events: adaptAuditEvents(payload.data),
      source: "api",
      forbidden: false,
      nextOffset: typeof payload.nextOffset === "number" ? payload.nextOffset : undefined,
    };
  } catch (err) {
    // 403 = gate RBAC `audit.read` → estado "acesso não permitido" (não é falha de sistema).
    if (err instanceof ApiError && err.status === 403) {
      return { ...emptyAuditEvents("fallback"), forbidden: true };
    }
    // Erro real (5xx, rede) → lista vazia + fallback. NUNCA fabrica dado; a UI tenta de novo no refresh.
    return emptyAuditEvents("fallback");
  }
}

// Monta a query server-side. Ação/ator são match exato (o backend compara `===`); período por from/to. `to`
// vira fim-do-dia para incluir o dia inteiro escolhido no seletor de data.
export function buildQuery(params: AuditEventsQuery): string {
  const query = new URLSearchParams();
  if (params.action?.trim()) query.set("action", params.action.trim());
  if (params.actorId?.trim()) query.set("actorId", params.actorId.trim());
  if (params.from?.trim()) query.set("from", auditDayBoundary(params.from.trim(), false));
  if (params.to?.trim()) query.set("to", auditDayBoundary(params.to.trim(), true));
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params.offset && Number.isFinite(params.offset)) query.set("offset", String(params.offset));
  const qs = query.toString();
  return qs ? `?${qs}` : "";
}

// Mantém a ordem da primeira ocorrência quando páginas se sobrepõem.
export function appendAuditPage(previous: AuditEventsData, page: AuditEventsData): AuditEventsData {
  if (page.source !== "api" || page.forbidden) return page.forbidden ? page : previous;
  const seen = new Set(previous.events.map((event) => event.id));
  const events = [...previous.events];
  for (const event of page.events) {
    if (!seen.has(event.id)) { seen.add(event.id); events.push(event); }
  }
  return { ...page, events };
}
