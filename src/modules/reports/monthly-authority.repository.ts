import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import type { AuthorityReadContext } from "../authority/authority-portal-read-context.js";
import { PrismaAuthorityUnitRepository } from "../authority/authority-unit.repository.js";
import { resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { IMPOUND_EXIT_KINDS } from "../impound/impound.types.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../legacy-archive/legacy-archive-promotion.types.js";
import { resolveMonthlyCustody } from "./monthly-authority.custody.js";
import type {
  MonthlyCustodyEvent,
  MonthlyCustodyExit,
  MonthlyCustodyPosition,
  MonthlyCustodyTransfer,
  MonthlyCustodyWindow,
} from "./monthly-authority.custody.types.js";
import { monthlyAuthorityWindow, type MonthlyAuthorityFilters } from "./monthly-authority.validators.js";
import { resolveOrganizationTimezone } from "./notification-edict.service.js";
import type { ReportActor } from "./report.types.js";

export type MonthlyAuthorityCustody = {
  readonly processId: string;
  readonly transferredFromPreviousAgreement: boolean | null;
  readonly position: MonthlyCustodyPosition;
};

type Page = { readonly limit: number; readonly offset: number };

export function projectMonthlyAuthorityCustody(
  candidates: readonly MonthlyAuthorityCustody[],
  filters: Pick<MonthlyAuthorityFilters, "dateMode" | "transferredFromPreviousAgreement">,
  page?: Page,
) {
  const marker = filters.transferredFromPreviousAgreement;
  const custodies = candidates.filter((row) => marker === undefined || row.transferredFromPreviousAgreement === marker);
  const totals = { recolhidos: 0, liberados: 0, emPatio: 0 };
  const movements: MonthlyAuthorityCustody[] = [];
  for (const row of custodies) {
    const { recolhido, liberado, inYardId } = row.position;
    totals.recolhidos += Number(recolhido);
    totals.liberados += Number(liberado);
    totals.emPatio += Number(inYardId !== null);
    if ((filters.dateMode !== "exit" && recolhido) || (filters.dateMode !== "entry" && liberado)) {
      movements.push(row);
    }
  }

  movements.sort((left, right) => {
    const leftTime = left.position.entry?.at.getTime() ?? Number.MAX_SAFE_INTEGER;
    const rightTime = right.position.entry?.at.getTime() ?? Number.MAX_SAFE_INTEGER;
    return leftTime - rightTime || left.processId.localeCompare(right.processId);
  });
  return {
    custodies,
    totals,
    total: movements.length,
    rows: page === undefined ? movements : movements.slice(page.offset, page.offset + page.limit),
  };
}

// This predicate is also exercised directly against PostgreSQL: the chronology
// independently enforces its cutoff, so checking the final totals alone would
// allow an inclusive database predicate to survive a mutation.
export function monthlyCustodyExitSelection(tenantId: string, window: MonthlyCustodyWindow): Prisma.ProcessExitWhereInput {
  return { tenant_id: tenantId, kind: { in: [...IMPOUND_EXIT_KINDS] }, exit_at: { lt: window.toExclusive } };
}

function physicalExit(row: { kind: string; exit_at: Date }): MonthlyCustodyExit[] {
  const kind = IMPOUND_EXIT_KINDS.find((value) => value === row.kind);
  return kind === undefined ? [] : [{ kind, at: row.exit_at }];
}

function payloadText(payload: Prisma.JsonValue, field: string): string | undefined {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const value = payload[field];
  return typeof value === "string" ? value : undefined;
}

function custodyEvent(row: {
  type: string;
  seq: number;
  occurred_at: Date;
  actor_id: string | null;
  payload: Prisma.JsonValue;
}): (MonthlyCustodyEvent & { readonly actorId: string | null })[] {
  const event = { seq: row.seq, at: row.occurred_at, actorId: row.actor_id };
  if (row.type === "RELEASE" || row.type === "PRESENTATION") return [{ ...event, type: row.type }];
  if (row.type === "YARD_TRANSFER") {
    const phase = payloadText(row.payload, "phase");
    return [{ ...event, type: row.type, ...(phase === undefined ? {} : { phase }) }];
  }
  if (row.type === "STATUS_CHANGE") {
    const from = payloadText(row.payload, "from");
    const to = payloadText(row.payload, "to");
    const reason = payloadText(row.payload, "reason");
    if (from !== undefined && to !== undefined) {
      return [{ ...event, type: row.type, from, to, ...(reason === undefined ? {} : { reason }) }];
    }
  }
  return [];
}

function receivedTransfer(row: {
  id: string; from_yard_id: string; to_yard_id: string; closed_at: Date | null;
}): MonthlyCustodyTransfer[] {
  if (row.closed_at === null) return [];
  return [{ id: row.id, fromYardId: row.from_yard_id, toYardId: row.to_yard_id, status: "RECEIVED", closedAt: row.closed_at }];
}

async function previousAgreementMarkers(tx: Prisma.TransactionClient, tenantId: string, processIds: string[]) {
  if (processIds.length === 0) return new Map<string, boolean>();
  const matches = await tx.$queryRaw<Array<{ process_id: string; marker: boolean }>>`
    WITH candidates AS (
      SELECT hr.id, m.target_id AS process_id
      FROM legacy_record_maps m
      JOIN historical_records hr ON hr.tenant_id = m.tenant_id AND hr.source_system = m.source_system
        AND hr.source_table = m.source_table AND hr.source_key = m.source_key
      WHERE m.tenant_id = ${tenantId}::uuid AND m.source_table = 'veiculos'
        AND m.target_model = 'ImpoundProcess' AND m.relation_type = '1:1'
        AND m.target_id = ANY(${processIds}::uuid[])
      UNION
      SELECT hr.id, l.target_entity_id
      FROM historical_links l
      JOIN historical_records hr ON hr.tenant_id = l.tenant_id AND hr.id = l.historical_record_id
      WHERE l.tenant_id = ${tenantId}::uuid AND l.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE}
        AND l.relation = ${PROMOTION_LINK_RELATION} AND l.match_confidence = 'exact'
        AND l.target_entity_id = ANY(${processIds}::uuid[]) AND hr.source_table = 'veiculos'
    ), unique_candidates AS (
      SELECT process_id, min(id::text)::uuid AS historical_id
      FROM candidates
      GROUP BY process_id
      HAVING count(*) = 1
    )
    SELECT u.process_id, (hr.payload->>'ve_trans_conv_ant' = 'S') AS marker
    FROM unique_candidates u
    JOIN historical_records hr ON hr.tenant_id = ${tenantId}::uuid AND hr.id = u.historical_id
    WHERE hr.record_class IN ('work', 'historical', 'both') AND hr.payload->>'ve_apagado' = 'N'
      AND hr.payload->>'ve_trans_conv_ant' IN ('S', 'N')
      AND NOT EXISTS (
        SELECT 1 FROM legacy_record_maps m
        WHERE m.tenant_id = hr.tenant_id AND m.source_system = hr.source_system
          AND m.source_table = hr.source_table AND m.source_key = hr.source_key
          AND m.target_model = 'ImpoundProcess' AND m.target_id <> u.process_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM historical_links l
        WHERE l.tenant_id = hr.tenant_id AND l.historical_record_id = hr.id
          AND l.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE}
          AND l.relation = ${PROMOTION_LINK_RELATION} AND l.target_entity_id <> u.process_id
      )
  `;
  return new Map(matches.map((row) => [row.process_id, row.marker]));
}

export type MonthlyAuthorityAccess =
  | { readonly kind: "console"; readonly actor: ReportActor }
  | { readonly kind: "portal"; readonly tenantId: string; readonly context: AuthorityReadContext };

export class PrismaMonthlyAuthorityRepository {
  constructor(
    private readonly client: PrismaClient,
    private readonly timezone: (tenantId: string) => Promise<string> = resolveOrganizationTimezone,
  ) {}

  readConsole(actor: ReportActor, filters: MonthlyAuthorityFilters, page?: Page) {
    return this.read({ kind: "console", actor }, filters, page);
  }

  // tenantId is the portal deployment binding used by AuthorityPortalReadContextResolver.
  readPortal(tenantId: string, context: AuthorityReadContext, filters: MonthlyAuthorityFilters, page?: Page) {
    return this.read({ kind: "portal", tenantId, context }, filters, page);
  }

  private async read(access: MonthlyAuthorityAccess, filters: MonthlyAuthorityFilters, page?: Page) {
    const request = await this.prepareRead(access, filters);
    if (request.unitIds?.length === 0) return projectMonthlyAuthorityCustody([], filters, page);
    return withTenantRls(this.client, request.tenantId, (tx) => this.readInSnapshot(tx, request, page), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }

  // Resolve the calendar and the authorized unit filter before opening the report snapshot.
  async prepareRead(access: MonthlyAuthorityAccess, filters: MonthlyAuthorityFilters) {
    const tenantId = access.kind === "console" ? access.actor.tenantId : access.tenantId;
    if (access.kind === "portal" && access.context.unitIds.length === 0) {
      return { access, tenantId, filters, window: null, unitIds: [] };
    }
    const window = monthlyAuthorityWindow(filters, await this.timezone(tenantId));
    const selectedUnits = filters.authorityUnitId === undefined
      ? undefined
      : await new PrismaAuthorityUnitRepository(this.client).descendantUnitIds(tenantId, filters.authorityUnitId);
    const unitIds = access.kind === "console"
      ? selectedUnits
      : access.context.unitIds.filter((id) => selectedUnits === undefined || selectedUnits.includes(id));
    return { access, tenantId, filters, window, unitIds };
  }

  // Composition may supply its tenant-bound transaction so custody, history,
  // receipts and projection share the same report snapshot.
  async readInSnapshot(
    tx: Prisma.TransactionClient,
    request: Awaited<ReturnType<PrismaMonthlyAuthorityRepository["prepareRead"]>>,
    page?: Page,
  ) {
    const { access, tenantId, filters, window, unitIds } = request;
    const empty = () => projectMonthlyAuthorityCustody([], filters, page);
    if (window === null || unitIds?.length === 0) return empty();

    const reach = access.kind === "console" ? await resolveActorAccessScope({
      listByUserForTenant: (userId, organizationId) => resolveCanonicalUserAccessScopes(tx, userId, organizationId),
    }, access.actor) : undefined;
    const restrictedYards = reach?.organizationWide === false ? [...reach.yardIds] : undefined;
    const yards = await tx.yard.findMany({
      where: { tenant_id: tenantId, id: restrictedYards === undefined ? undefined : { in: restrictedYards } },
      select: { id: true },
    });
    const allowedYardIds = yards.map(({ id }) => id).filter((id) => filters.yardId === undefined || id === filters.yardId);
    if (allowedYardIds.length === 0) return empty();

    const processes = await tx.impoundProcess.findMany({
      where: {
        tenant_id: tenantId,
        entered_at: { lt: window.toExclusive },
        branch_id: filters.branchId,
        vehicle_type_id: filters.vehicleTypeId,
        origin_authority: filters.origin,
        service_order: unitIds === undefined ? undefined : {
          tenant_id: tenantId,
          authority_unit_id: { in: [...unitIds] },
        },
        OR: [
          { yard_id: { in: allowedYardIds } },
          { yard_transfers: { some: { tenant_id: tenantId, status: "RECEIVED", from_yard_id: { in: allowedYardIds } } } },
          { yard_transfers: { some: { tenant_id: tenantId, status: "RECEIVED", to_yard_id: { in: allowedYardIds } } } },
        ],
      },
      select: {
        id: true, entered_at: true, yard_id: true, voided_at: true,
        events: {
          where: {
            tenant_id: tenantId,
            occurred_at: { lt: window.toExclusive },
            type: { in: ["RELEASE", "STATUS_CHANGE", "YARD_TRANSFER", "PRESENTATION"] },
          },
          orderBy: { seq: "asc" },
          select: { seq: true, type: true, payload: true, actor_id: true, occurred_at: true },
        },
        process_exits: {
          where: monthlyCustodyExitSelection(tenantId, window),
          select: { kind: true, exit_at: true },
        },
        void_actions: {
          where: { tenant_id: tenantId, occurred_at: { lt: window.toExclusive } },
          select: { occurred_at: true },
        },
        // A primeira troca recebida, mesmo futura, prova o pátio original.
        // A cronologia usa somente os recebimentos eficazes em cada corte.
        yard_transfers: {
          where: { tenant_id: tenantId, status: "RECEIVED" },
          orderBy: [{ closed_at: "asc" }, { id: "asc" }],
          select: { id: true, from_yard_id: true, to_yard_id: true, closed_at: true },
        },
      },
    });

    const visible = processes.flatMap((process) => {
      const transfers = process.yard_transfers.flatMap(receivedTransfer);
      const yardId = process.yard_id ?? transfers.at(-1)?.toYardId;
      if (yardId === undefined) return [];
      const events = process.events.flatMap(custodyEvent);
      const voidedAt = process.void_actions[0]?.occurred_at ?? process.voided_at;
      const legacyRecyclingAt = events.find((event) => event.type === "STATUS_CHANGE" && event.to === "DIRECT_RECYCLING"
        && event.reason !== "two_strikes_scrap" && event.reason !== "unrecoverable_direct")?.at;
      const position = resolveMonthlyCustody({
        enteredAt: process.entered_at,
        yardId,
        events,
        exits: process.process_exits.flatMap(physicalExit),
        transfers,
        ...(voidedAt === null ? {} : { voidedAt }),
        ...(legacyRecyclingAt === undefined ? {} : { legacyRecyclingAt }),
      }, window, { allowedYardIds });
      if (position.entry === null && position.exit === null && position.inYardId === null) return [];
      return [{ processId: process.id, position }];
    });
    const markers = await previousAgreementMarkers(tx, tenantId, visible.map(({ processId }) => processId));
    return projectMonthlyAuthorityCustody(visible.map((row) => ({
      ...row,
      transferredFromPreviousAgreement: markers.get(row.processId) ?? null,
    })), filters, page);
  }
}
