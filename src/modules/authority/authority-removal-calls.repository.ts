import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { FieldDispatch, FieldDispatchEvent, FieldDispatchStatus } from "../field-dispatch/field-dispatch.types.js";
import { portalAccessLogData } from "../portal-shared/portal-access-log.repository.js";
import type { PortalAccessLogRepository } from "../portal-shared/portal-access-log.types.js";
import type { InMemoryWorkOrderRepository } from "../work-orders/work-order.repository.js";
import {
  AUTHORITY_CALL_SITUATIONS,
  EMPTY_CALLS_SUMMARY,
  LIVE_DISPATCH_STATUSES,
  authorityCallSituation,
  isLiveDispatch,
  type AuthorityCallRow,
  type AuthorityCallSituation,
  type AuthorityCallsPage,
  type AuthorityRemovalCallsRepository,
  type ConfirmAuthorityArrivalInput,
  type ConfirmAuthorityArrivalOutcome,
  type ListAuthorityCallsInput,
} from "./authority-removal-calls.types.js";
import type { InMemoryAuthorityRemovalRepository } from "./authority-removal.repository.js";
import type { AuthorityRemovalStatus } from "./authority-removal.types.js";

// Leitura e confirmação dos chamados pelo portal. O recorte é SEMPRE a unidade gravada no pedido, dentro das unidades da
// credencial da sessão; sem unidade não há consulta. O pedido juntado a outro mostra o andamento do principal, mas a
// confirmação fica na linha do próprio órgão, e nada na resposta diz que houve junção.

type CallSqlRow = {
  readonly callRef: string;
  readonly plate: string | null;
  readonly requestedAt: Date;
  readonly callStatus: AuthorityRemovalStatus;
  readonly situation: AuthorityCallSituation;
  readonly confirmedAt: Date | null;
  readonly dispatchId: string | null;
  readonly dispatchStatus: FieldDispatchStatus | null;
  readonly estimatedMinutes: number | null;
  readonly acceptedAt: Date | null;
  readonly dispatchUpdatedAt: Date | null;
  readonly arrivedAt: Date | null;
  readonly completedAt: Date | null;
};

function scopedCalls(tenantId: string, unitIds: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    WITH scoped AS (
      SELECT arr.id, arr.photo_target_ref, arr.plate, arr.requested_at, arr.authority_arrival_confirmed_at,
             CASE WHEN o.status IN ('cancelled', 'rejected') THEN 'CANCELLED' ELSE p.status END AS call_status,
             o.status AS work_order_status, d.id AS dispatch_id, d.status AS dispatch_status,
             d.accepted_at, d.updated_at AS dispatch_updated_at, d.arrived_at, d.completed_at,
             CASE WHEN jsonb_typeof(d.metadata->'estimatedMinutes') = 'number'
                  THEN (d.metadata->>'estimatedMinutes')::float8 END AS estimated_minutes
        FROM authority_removal_requests arr
        JOIN authority_removal_requests p
          ON p.tenant_id = arr.tenant_id AND p.id = COALESCE(arr.merged_into_id, arr.id)
        LEFT JOIN work_orders o ON o.tenant_id = p.tenant_id AND o.id = p.work_order_id
        LEFT JOIN LATERAL (
          SELECT f.id, f.status, f.accepted_at, f.updated_at, f.arrived_at, f.completed_at, f.metadata
            FROM field_dispatches f
           WHERE f.tenant_id = p.tenant_id AND f.work_order_id = p.work_order_id AND f.status <> 'draft'
           ORDER BY f.created_at DESC, f.id DESC
           LIMIT 1
        ) d ON true
       WHERE arr.tenant_id = ${tenantId}::uuid
         AND arr.authority_unit_id = ANY(${[...unitIds]}::uuid[])
    ), calls AS (
      SELECT scoped.*,
             CASE WHEN call_status = 'CANCELLED' OR work_order_status = 'completed' OR dispatch_status = 'completed' THEN 'closed'
                  WHEN dispatch_status IN ('arrived', 'in_service') THEN 'arrived'
                  WHEN dispatch_status IN ('accepted', 'on_route') THEN 'on_the_way'
                  ELSE 'waiting' END AS situation
        FROM scoped
    )`;
}

export class PrismaAuthorityRemovalCallsRepository implements AuthorityRemovalCallsRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async listPortalCalls(input: ListAuthorityCallsInput): Promise<AuthorityCallsPage> {
    if (input.unitIds.length === 0) return { items: [], total: 0, summary: EMPTY_CALLS_SUMMARY };
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const calls = scopedCalls(input.tenantId, input.unitIds);
      const situation = input.situation ?? null;
      const rows = await tx.$queryRaw<CallSqlRow[]>(Prisma.sql`
        ${calls}
        SELECT photo_target_ref AS "callRef", plate, requested_at AS "requestedAt", call_status AS "callStatus", situation,
               authority_arrival_confirmed_at AS "confirmedAt", dispatch_id AS "dispatchId",
               dispatch_status AS "dispatchStatus", estimated_minutes AS "estimatedMinutes", accepted_at AS "acceptedAt",
               dispatch_updated_at AS "dispatchUpdatedAt", arrived_at AS "arrivedAt", completed_at AS "completedAt"
          FROM calls
         WHERE (${situation}::text IS NULL OR situation = ${situation}::text)
         ORDER BY requested_at DESC, id DESC
         LIMIT ${input.limit}::int OFFSET ${input.offset}::int`);
      const counted = await tx.$queryRaw<Array<{ situation: AuthorityCallSituation; total: bigint }>>(Prisma.sql`
        ${calls}
        SELECT situation, count(*)::bigint AS total FROM calls GROUP BY situation`);
      const dispatchIds = rows.flatMap((row) => (row.dispatchId ? [row.dispatchId] : []));
      const events = dispatchIds.length === 0 ? [] : await tx.$queryRaw<
        Array<{ dispatchId: string; status: FieldDispatchStatus; occurredAt: Date }>
      >`
        SELECT dispatch_id AS "dispatchId", to_status AS status, created_at AS "occurredAt"
          FROM field_dispatch_events
         WHERE tenant_id = ${input.tenantId}::uuid AND dispatch_id = ANY(${dispatchIds}::uuid[])
           AND to_status IS NOT NULL AND to_status <> 'draft' AND to_status IS DISTINCT FROM from_status
         ORDER BY created_at, id`;

      const summary = { ...EMPTY_CALLS_SUMMARY };
      for (const row of counted) summary[row.situation] = Number(row.total);
      return {
        items: rows.map((row) => ({
          callRef: row.callRef,
          plate: row.plate,
          requestedAt: row.requestedAt,
          callStatus: row.callStatus,
          situation: row.situation,
          dispatch: row.dispatchStatus && row.dispatchUpdatedAt
            ? {
                status: row.dispatchStatus,
                estimatedMinutes: row.estimatedMinutes,
                acceptedAt: row.acceptedAt,
                updatedAt: row.dispatchUpdatedAt,
                arrivedAt: row.arrivedAt,
                completedAt: row.completedAt,
              }
            : null,
          timeline: events
            .filter((event) => event.dispatchId === row.dispatchId)
            .map(({ status, occurredAt }) => ({ status, occurredAt })),
          authorityArrivalConfirmedAt: row.confirmedAt,
        })),
        total: totalOf(summary, input.situation),
        summary,
      };
    });
  }

  // Trava o pedido e o principal na mesma ordem da triagem (por id), e o UPDATE condicional é a única porta de estado: a
  // recusa se explica DEPOIS, relendo a linha travada. Quem cancela a OS muda o pedido na mesma transação, então ou a
  // confirmação entra antes do cancelamento, ou encontra o chamado cancelado.
  async confirmArrivalAtomic(input: ConfirmAuthorityArrivalInput): Promise<ConfirmAuthorityArrivalOutcome> {
    if (input.unitIds.length === 0) return { kind: "not_found" };
    const unitIds = [...input.unitIds];
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      await tx.$queryRaw`
        SELECT locked.id
          FROM authority_removal_requests locked
         WHERE locked.tenant_id = ${input.tenantId}::uuid
           AND locked.id IN (
             SELECT unnest(ARRAY[own.id, own.merged_into_id])
               FROM authority_removal_requests own
              WHERE own.tenant_id = ${input.tenantId}::uuid
                AND own.photo_target_ref = ${input.callRef}::uuid
                AND own.authority_unit_id = ANY(${unitIds}::uuid[]))
         ORDER BY locked.id FOR UPDATE`;
      const confirmed = await tx.$queryRaw<Array<{ id: string; confirmedAt: Date }>>`
        UPDATE authority_removal_requests target
           SET authority_arrival_confirmed_at = ${input.confirmedAt}::timestamptz,
               authority_arrival_confirmed_by = ${input.credentialId}::uuid,
               updated_at = clock_timestamp()
          FROM authority_removal_requests p
          JOIN work_orders o ON o.tenant_id = p.tenant_id AND o.id = p.work_order_id
         WHERE target.tenant_id = ${input.tenantId}::uuid
           AND target.photo_target_ref = ${input.callRef}::uuid
           AND target.authority_unit_id = ANY(${unitIds}::uuid[])
           AND p.tenant_id = target.tenant_id
           AND p.id = COALESCE(target.merged_into_id, target.id)
           AND p.status = 'DISPATCHED' AND target.authority_arrival_confirmed_at IS NULL
           AND o.status NOT IN ('cancelled', 'rejected')
           AND (SELECT f.status FROM field_dispatches f
                 WHERE f.tenant_id = p.tenant_id AND f.work_order_id = p.work_order_id AND f.status <> 'draft'
                 ORDER BY f.created_at DESC, f.id DESC LIMIT 1) = ANY(${[...LIVE_DISPATCH_STATUSES]}::text[])
        RETURNING target.id, target.authority_arrival_confirmed_at AS "confirmedAt"`;
      if (confirmed[0]) {
        const { AuditLogRepository } = await import("../core-saas/repositories/audit-log.repository.js");
        await new AuditLogRepository(tx).create({
          tenant_id: input.tenantId,
          actor_user_id: null, // o ator é a credencial do órgão, guardada na própria linha
          action: "authority_removal.arrival_confirmed",
          entity: "authority_removal_request",
          entity_id: confirmed[0].id,
          metadata: { confirmedAt: confirmed[0].confirmedAt.toISOString() },
        });
        if (input.accessEntry) {
          await tx.portalAccessLog.create({
            data: portalAccessLogData({ ...input.accessEntry, tenantId: input.tenantId }),
          });
        }
        return { kind: "confirmed", confirmedAt: confirmed[0].confirmedAt };
      }

      const [current] = await tx.$queryRaw<Array<{ confirmedAt: Date | null; cancelled: boolean }>>`
        SELECT own.authority_arrival_confirmed_at AS "confirmedAt",
               (p.status = 'CANCELLED' OR COALESCE(o.status IN ('cancelled', 'rejected'), false)) AS cancelled
          FROM authority_removal_requests own
          JOIN authority_removal_requests p
            ON p.tenant_id = own.tenant_id AND p.id = COALESCE(own.merged_into_id, own.id)
          LEFT JOIN work_orders o ON o.tenant_id = p.tenant_id AND o.id = p.work_order_id
         WHERE own.tenant_id = ${input.tenantId}::uuid
           AND own.photo_target_ref = ${input.callRef}::uuid
           AND own.authority_unit_id = ANY(${unitIds}::uuid[])`;
      return explainRefusal(current);
    });
  }
}

function explainRefusal(current: { readonly confirmedAt: Date | null; readonly cancelled: boolean } | undefined): ConfirmAuthorityArrivalOutcome {
  if (!current) return { kind: "not_found" };
  if (current.confirmedAt) return { kind: "already_confirmed", confirmedAt: current.confirmedAt };
  return { kind: current.cancelled ? "call_cancelled" : "call_not_dispatched" };
}

function totalOf(summary: Readonly<Record<AuthorityCallSituation, number>>, situation?: AuthorityCallSituation): number {
  return situation ? summary[situation] : AUTHORITY_CALL_SITUATIONS.reduce((sum, key) => sum + summary[key], 0);
}

// ── InMemory (dev/teste) ────────────────────────────────────────────────────────────────────────────────────────
type DispatchReader = {
  list(input: { readonly tenantId: string; readonly workOrderId: string; readonly limit: number; readonly offset: number }): Promise<{ readonly items: readonly FieldDispatch[] }>;
  listTimeline(tenantId: string, dispatchId: string): Promise<readonly FieldDispatchEvent[]>;
};

type MemoryCall = { readonly requestId: string; readonly live: boolean; readonly row: AuthorityCallRow };

export class InMemoryAuthorityRemovalCallsRepository implements AuthorityRemovalCallsRepository {
  private readonly pendingConfirmations = new Map<string, Promise<ConfirmAuthorityArrivalOutcome>>();
  constructor(
    private readonly removals: InMemoryAuthorityRemovalRepository,
    private readonly workOrders: Pick<InMemoryWorkOrderRepository, "findById">,
    private readonly dispatches: DispatchReader,
    private readonly accessLog: PortalAccessLogRepository,
  ) {}

  async listPortalCalls(input: ListAuthorityCallsInput): Promise<AuthorityCallsPage> {
    const calls = await this.calls(input.tenantId, input.unitIds);
    const summary = { ...EMPTY_CALLS_SUMMARY };
    for (const call of calls) summary[call.row.situation] += 1;
    const items = calls
      .filter((call) => !input.situation || call.row.situation === input.situation)
      .sort((a, b) => b.row.requestedAt.getTime() - a.row.requestedAt.getTime() || (a.requestId < b.requestId ? 1 : -1))
      .slice(input.offset, input.offset + input.limit)
      .map((call) => call.row);
    return { items, total: totalOf(summary, input.situation), summary };
  }

  async confirmArrivalAtomic(input: ConfirmAuthorityArrivalInput): Promise<ConfirmAuthorityArrivalOutcome> {
    const key = `${input.tenantId}/${input.callRef}`;
    const previous = this.pendingConfirmations.get(key);
    // Uma falha de registro não impede a próxima tentativa de verificar e confirmar o mesmo chamado.
    const attempt = (previous?.catch(() => undefined) ?? Promise.resolve()).then(() => this.confirmAndLog(input));
    this.pendingConfirmations.set(key, attempt);
    try {
      return await attempt;
    } finally {
      if (this.pendingConfirmations.get(key) === attempt) this.pendingConfirmations.delete(key);
    }
  }

  private async confirmAndLog(input: ConfirmAuthorityArrivalInput): Promise<ConfirmAuthorityArrivalOutcome> {
    const call = (await this.calls(input.tenantId, input.unitIds)).find((item) => item.row.callRef === input.callRef);
    if (!call) return { kind: "not_found" };
    if (call.row.authorityArrivalConfirmedAt || call.row.callStatus !== "DISPATCHED" || !call.live) {
      return explainRefusal({ confirmedAt: call.row.authorityArrivalConfirmedAt, cancelled: call.row.callStatus === "CANCELLED" });
    }
    if (input.accessEntry) await this.accessLog.append({ ...input.accessEntry, tenantId: input.tenantId });
    const result = this.removals.confirmAuthorityArrival(input.tenantId, call.requestId, input.confirmedAt, input.credentialId);
    return { kind: result.changed ? "confirmed" : "already_confirmed", confirmedAt: result.confirmedAt };
  }

  private async calls(tenantId: string, unitIds: readonly string[]): Promise<MemoryCall[]> {
    const all = this.removals.readForTests().filter((row) => row.tenantId === tenantId);
    const calls: MemoryCall[] = [];
    for (const own of all) {
      if (!own.authorityUnitId || !unitIds.includes(own.authorityUnitId)) continue;
      const principal = all.find((other) => other.id === own.mergedIntoId) ?? own;
      const order = principal.workOrderId ? await this.workOrders.findById(tenantId, principal.workOrderId) : undefined;
      const dispatch = principal.workOrderId ? await this.latestDispatch(tenantId, principal.workOrderId) : undefined;
      const cancelled = principal.status === "CANCELLED" || order?.status === "cancelled" || order?.status === "rejected";
      // Em memória o despacho não marca o pedido; a leitura deriva o mesmo estado que o banco grava.
      const callStatus: AuthorityRemovalStatus = cancelled ? "CANCELLED" : dispatch ? "DISPATCHED" : principal.status;
      const events = dispatch ? await this.dispatches.listTimeline(tenantId, dispatch.id) : [];
      calls.push({
        requestId: own.id,
        live: isLiveDispatch(dispatch?.status),
        row: {
          callRef: own.photoTargetRef,
          plate: own.plate,
          requestedAt: own.requestedAt,
          callStatus,
          situation: authorityCallSituation(callStatus, order?.status ?? null, dispatch?.status ?? null),
          dispatch: dispatch
            ? {
                status: dispatch.status,
                estimatedMinutes: typeof dispatch.metadata.estimatedMinutes === "number" ? dispatch.metadata.estimatedMinutes : null,
                acceptedAt: dispatch.acceptedAt ?? null,
                updatedAt: dispatch.updatedAt,
                arrivedAt: dispatch.arrivedAt ?? null,
                completedAt: dispatch.completedAt ?? null,
              }
            : null,
          timeline: events.flatMap((event) =>
            event.toStatus && event.toStatus !== "draft" && event.toStatus !== event.fromStatus
              ? [{ status: event.toStatus, occurredAt: event.createdAt }]
              : []),
          authorityArrivalConfirmedAt: own.authorityArrivalConfirmedAt,
        },
      });
    }
    return calls;
  }

  private async latestDispatch(tenantId: string, workOrderId: string): Promise<FieldDispatch | undefined> {
    const { items } = await this.dispatches.list({ tenantId, workOrderId, limit: 100, offset: 0 });
    return items
      .filter((dispatch) => dispatch.status !== "draft")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))[0];
  }
}
