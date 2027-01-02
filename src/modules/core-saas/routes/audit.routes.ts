import { Router, type Request } from "express";

import type { AuditEvent } from "../types/core-saas.types.js";
import { resolveUsersReach } from "../access-scope/user-target-reach.js";
import { canReadUserTarget, isSamePerson } from "../access-scope/user-access-scope.js";
import { requirePermission, requireTenantContext } from "../middleware/rbac.middleware.js";
import type { ICoreSaasService } from "../services/core-saas-service.interface.js";
import { createUserNameResolver, resolveUserNames } from "../users/user-name-resolver.js";
import { handleAsyncRoute } from "./http.js";

// -----------------------------------------------------------------------------
// Ω4C PR-11 (D-Ω4C-AUD-FILTERS / D-Ω4C-AUD-ALLOWLIST-2.8) — Logs globais da organização.
// Reusa o store tenant-wide existente (getAuditEventsForTenant) e adiciona, no backend:
//  - filtros server-side (action exato, actorId exato, from/to por período);
//  - paginação (limit 1..200 default 50, offset >= 0), com nextOffset quando há mais;
//  - projeção §2.8: o DTO externo NUNCA carrega metadata (onde vivem ipAddress/userAgent), token,
//    refresh_token_hash nem corpo. Só a allowlist {id, action, actor_user_id, actorName, tenant_id, timestamp} e, no
//    evento de processo de custódia, processId para quem tem impound:read e alcança aquele processo.
// O tenant vem SEMPRE do ator autenticado (nunca X-Tenant-Id externo). 422 para filtro malformado.
// O pushdown SQL do filtro + índice (tenant_id, created_at) fica deferido a PR-11b (D-Ω4C-SESS-NOMIG):
// sob volume de teste, o prefixo tenant_id + ordenação basta.
// -----------------------------------------------------------------------------

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuditEventView = {
  readonly id: string;
  readonly action: string;
  readonly actor_user_id: string;
  readonly actorName?: string;
  readonly tenant_id: string;
  readonly timestamp: Date;
  /** Só quando o evento é de um processo de custódia e quem lê pode abrir a ficha dele. */
  readonly processId?: string;
};

type AuditQuery = {
  readonly action?: string;
  readonly actorId?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly limit: number;
  readonly offset: number;
};

type AuditActor = { readonly tenantId: string; readonly userId: string };
type ReadableActors = (actor: AuditActor, ids: readonly string[]) => Promise<ReadonlySet<string>>;

const readableActors: ReadableActors = async (actor, ids) => {
  const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: ids });
  return new Set(ids.filter((id) => canReadUserTarget(reach.actorScope, reach.scopeOf(id), isSamePerson(actor.userId, id))));
};

type ReachableProcesses = (actor: ReturnType<typeof requireTenantContext>, ids: readonly string[]) => Promise<ReadonlySet<string>>;

const reachableProcesses: ReachableProcesses = async (actor, ids) => {
  const { createDefaultImpoundService } = await import("../../impound/impound.service.js");
  return (await createDefaultImpoundService()).reachableProcessIds(actor, ids);
};

export function createAuditRouter(
  service: ICoreSaasService,
  resolveReadableActors: ReadableActors = readableActors,
  resolveReachableProcesses: ReachableProcesses = reachableProcesses,
): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission("audit.read"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const query = parseAuditQuery(request);

      const eventClass = readOptionalString(request.query.eventClass);
      if (eventClass && eventClass !== "financial_adjustment") {
        throw unprocessable("eventClass", "Unknown event class.");
      }

      if (eventClass === "financial_adjustment") {
        // O recorte por pessoa entra antes de contar e paginar: o total é o de quem lê. usuario-alvo=auditoria-financeira
        const candidates = await service.listFinancialAuditActorIds(actor.tenantId, query);
        const visible = await resolveReadableActors(actor, candidates);
        const page = await service.getFinancialAuditEvents(actor.tenantId, { ...query, visibleActorIds: [...visible] });
        const nextOffset = page.total > query.offset + query.limit ? query.offset + query.limit : undefined;
        response.status(200).json({ data: page.events.map(toFinancialAuditEventView), total: page.total,
          ...(nextOffset === undefined ? {} : { nextOffset }) });
        return;
      }

      const all = await service.getAuditEventsForTenant(actor.tenantId);
      const visible = await resolveReadableActors(actor, [...new Set(all.map((event) => event.actor_user_id))]);
      const filtered = all
        .filter((event) => visible.has(event.actor_user_id)) // usuario-alvo=auditoria-lista
        .filter((event) => matchesFilters(event, query))
        .sort((left, right) => sortMs(right.timestamp) - sortMs(left.timestamp));

      const page = filtered.slice(query.offset, query.offset + query.limit);
      const nextOffset = filtered.length > query.offset + query.limit ? query.offset + query.limit : undefined;

      // Só o nome, e só de quem o recorte acima já deixou o leitor ver. Sem pessoa (sistema), sem campo.
      const names = await resolveUserNames(createUserNameResolver(service), actor.tenantId, page.map((event) => event.actor_user_id));

      // O código do processo só vai a quem pode abrir a ficha: permissão e alcance no pátio.
      const processIds = actor.permissions.includes("impound:read") ? [...new Set(page.flatMap((event) => processIdOf(event) ?? []))] : [];
      const openable = processIds.length > 0 ? await resolveReachableProcesses(actor, processIds) : new Set<string>();

      response.status(200).json({
        data: page.map((event) => toAuditEventView(event, names.get(event.actor_user_id), openable)),
        ...(nextOffset === undefined ? {} : { nextOffset }),
      });
    }),
  );

  return router;
}

function toFinancialAuditEventView(event: AuditEvent & { readonly actorLabel: string }) {
  const kind = ["financial_entry.reversed", "charging.settlement_reversed"].includes(event.action) ? "reversal"
    : ["financial_title.status_changed", "cheque.cancelled"].includes(event.action) ? "cancellation" : "deletion";
  const descriptions: Readonly<Record<string, string>> = {
    "charging.settlement_reversed": "Estorno de quitação do veículo",
    "cheque.cancelled": "Cancelamento de cheque",
    "cheque.deleted": "Exclusão de cheque",
    "financial_account.deleted": "Exclusão de conta financeira",
    "financial_entry.deleted": "Exclusão de lançamento financeiro",
    "financial_entry.reversed": "Estorno de lançamento financeiro",
    "financial_title.deleted": "Exclusão de título financeiro",
    "financial_title.status_changed": "Cancelamento de título financeiro",
    "work_order.financial_item_deleted": "Exclusão de item financeiro da OS",
  };
  const description = descriptions[event.action] ?? "Ajuste financeiro";
  return { id: event.id, kind, action: event.action, actorId: event.actor_user_id,
    actorLabel: event.actorLabel, occurredAt: event.timestamp, description };
}

// §2.8: allowlist estrita. metadata (ipAddress/userAgent) NUNCA sai. tenant_id aqui é o do PRÓPRIO ator
// autenticado (não um X-Tenant-Id externo) e faz parte do contrato estável consumido pela tela de Auditoria.
function toAuditEventView(event: AuditEvent, actorName: string | undefined, openable: ReadonlySet<string>): AuditEventView {
  const processId = processIdOf(event);
  return {
    id: event.id,
    action: event.action,
    actor_user_id: event.actor_user_id,
    ...(actorName ? { actorName } : {}),
    tenant_id: event.tenant_id,
    timestamp: event.timestamp,
    ...(processId && openable.has(processId) ? { processId } : {}),
  };
}

function processIdOf(event: AuditEvent): string | undefined {
  const { resourceType, resourceId } = event.metadata ?? {};
  return resourceType === "impound_process" && typeof resourceId === "string" && UUID_PATTERN.test(resourceId) ? resourceId : undefined;
}

function matchesFilters(event: AuditEvent, query: AuditQuery): boolean {
  if (query.action && event.action !== query.action) {
    return false;
  }

  if (query.actorId && event.actor_user_id !== query.actorId) {
    return false;
  }

  const at = sortMs(event.timestamp);

  if (query.from && at < query.from.getTime()) {
    return false;
  }

  if (query.to && at > query.to.getTime()) {
    return false;
  }

  return true;
}

function parseAuditQuery(request: Request): AuditQuery {
  return {
    action: readOptionalString(request.query.action),
    actorId: readOptionalString(request.query.actorId),
    from: readOptionalDate(request.query.from, "from"),
    to: readOptionalDate(request.query.to, "to"),
    limit: readLimit(request.query.limit),
    offset: readOffset(request.query.offset),
  };
}

function readOptionalString(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;

  if (typeof raw !== "string") {
    return undefined;
  }

  const trimmed = raw.trim();

  return trimmed.length > 0 ? trimmed : undefined;
}

function readOptionalDate(value: unknown, field: string): Date | undefined {
  const raw = Array.isArray(value) ? value[0] : value;

  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }

  if (typeof raw !== "string") {
    throw unprocessable(field, `${field} must be an ISO-8601 date.`);
  }

  const parsed = new Date(raw);

  if (Number.isNaN(parsed.getTime())) {
    throw unprocessable(field, `${field} must be an ISO-8601 date.`);
  }

  return parsed;
}

function readLimit(value: unknown): number {
  const raw = Array.isArray(value) ? value[0] : value;

  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_LIMIT;
  }

  const parsed = Number(raw);

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
    throw unprocessable("limit", `limit must be an integer between 1 and ${MAX_LIMIT}.`);
  }

  return parsed;
}

function readOffset(value: unknown): number {
  const raw = Array.isArray(value) ? value[0] : value;

  if (raw === undefined || raw === null || raw === "") {
    return 0;
  }

  const parsed = Number(raw);

  if (!Number.isInteger(parsed) || parsed < 0) {
    throw unprocessable("offset", "offset must be a non-negative integer.");
  }

  return parsed;
}

function sortMs(value: Date | string | undefined): number {
  if (value instanceof Date) {
    return value.getTime();
  }

  if (typeof value === "string") {
    const parsed = new Date(value);

    return Number.isNaN(parsed.getTime()) ? Number.NEGATIVE_INFINITY : parsed.getTime();
  }

  return Number.NEGATIVE_INFINITY;
}

function unprocessable(field: string, message: string) {
  return {
    statusCode: 422,
    code: "UNPROCESSABLE_ENTITY",
    reason: `invalid_${field}`,
    message,
  };
}
