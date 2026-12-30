import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessScopedResource } from "../core-saas/access-scope/user-access-scope.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import {
  encodeRemovalAlarmCursor,
  lockRemovalAlarmCreation,
  type AuthorityRemovalAlarmCursor,
} from "./authority-removal-queue-alarm.js";
import {
  toAuthorityRemovalDetail,
  toAuthorityRemovalHandoff,
  type HandoffCallRow,
  toAuthorityRemovalQueueItem,
  type AuthorityRemovalDetailRow,
  type AuthorityRemovalQueueRow,
} from "./authority-removal-queue.dto.js";
import { REMOVAL_VISIBLE_TEXT_SQL_PATTERN } from "./authority-removal-text.js";
import { authorityRemovalReachYards, type JoinedRemovalEntry } from "./authority-removal.types.js";
import type {
  AuthorityRemovalAlarmPage,
  AuthorityRemovalClaimsFilter,
  AuthorityRemovalClaimsPage,
  AuthorityRemovalDetail,
  AuthorityRemovalOptions,
  AuthorityRemovalQueueActor,
  AuthorityRemovalQueueFilter,
  AuthorityRemovalQueuePage,
} from "./authority-removal-queue.types.js";

// Mesmo recorte de authorityRemovalReachYards: o pátio explícito do chamado ativo tem precedência.
export function buildRemovalYardAccessPredicate(scope: EffectiveUserAccessScope): Prisma.Sql {
  if (scope.organizationWide) return Prisma.sql`TRUE`;
  const yardIds = [...scope.yardIds];
  if (yardIds.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`(
    r.yard_id = ANY(${yardIds}::uuid[])
    OR ((r.yard_id IS NULL OR r.status NOT IN ('OPEN', 'RECEIVED')) AND ip.yard_id = ANY(${yardIds}::uuid[]))
  )`; // TRI:m-07
}

// O pedido juntado de OUTRO órgão segue a mesma regra do pedido: o pátio dele, ou a empresa inteira. O que o próprio órgão do
// pedido mandou depois é do mesmo pedido e aparece sempre. O que fica de fora é contado, nunca mostrado.
export function canReadJoinedEntry(scope: EffectiveUserAccessScope, entry: JoinedRemovalEntry, principal: { readonly credentialId: string }): boolean {
  return scope.organizationWide || entry.credentialId === principal.credentialId || (entry.yardId !== null && scope.yardIds.has(entry.yardId)); // TRI:m-12
}

const PROCESS_JOIN = Prisma.sql`
  LEFT JOIN impound_processes ip ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id`;

const ITEM_FROM = Prisma.sql`
  FROM authority_removal_requests r ${PROCESS_JOIN}
  LEFT JOIN yards y ON y.tenant_id = r.tenant_id AND y.id = COALESCE(r.yard_id, ip.yard_id)
  LEFT JOIN yards ry ON ry.tenant_id = r.tenant_id AND ry.id = r.yard_id AND ry.active = true
  LEFT JOIN work_orders wo ON wo.tenant_id = r.tenant_id AND wo.id = r.work_order_id
  LEFT JOIN service_catalog sc ON sc.tenant_id = r.tenant_id AND sc.id = r.service_catalog_id
  LEFT JOIN authority_units au ON au.tenant_id = r.tenant_id AND au.id = r.authority_unit_id
  LEFT JOIN authority_credentials c ON c.tenant_id = r.tenant_id AND c.id = r.credential_id`;

const SERVICE_READY = Prisma.sql`COALESCE(sc.is_active = true AND sc.custody_profile_id IS NOT NULL, false)`;
const VEHICLE_MODEL = Prisma.sql`COALESCE(r.vehicle_model, r.vehicle_detail->>'model')`;

const ITEM_COLUMNS = Prisma.sql`
  r.id, r.plate, r.owner_name, ${VEHICLE_MODEL} AS vehicle_model, r.vehicle_color, r.status, r.requested_at,
  r.received_at, r.updated_at, r.new_info_at, jsonb_array_length(r.joined_entries) AS joined_count, r.authority_unit_id,
  au.name AS authority_unit_name, c.authority_name, r.tow_type, r.occurrence_type, r.city, r.state, r.address, r.location_note,
  r.latitude::float8 AS latitude, r.longitude::float8 AS longitude, r.vehicle_quantity, r.work_order_id, wo.tow_km_to_delivery,
  COALESCE(r.yard_id, ip.yard_id) AS yard_id, y.name AS yard_name, ry.id IS NOT NULL AS yard_ready, ${SERVICE_READY} AS service_ready`;

// A mesma regra de pendingFieldsOf, para o filtro e o total saírem do banco. O teste da fila compara as duas.
function isBlankSql(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(COALESCE(${column}, '') COLLATE "C" !~ ${REMOVAL_VISIBLE_TEXT_SQL_PATTERN})`;
}

const HAS_PENDING = Prisma.sql`(r.status = 'OPEN' AND r.work_order_id IS NULL AND (
  ${isBlankSql(Prisma.sql`r.owner_name`)} OR ${isBlankSql(Prisma.sql`r.plate`)} OR ${isBlankSql(VEHICLE_MODEL)}
  OR ${isBlankSql(Prisma.sql`r.vehicle_color`)} OR ry.id IS NULL OR NOT ${SERVICE_READY}
  OR (${isBlankSql(Prisma.sql`r.address`)} AND ${isBlankSql(Prisma.sql`r.location_note`)}
      AND (r.latitude IS NULL OR r.longitude IS NULL))))`;

function buildQueueFilter(filter: Omit<AuthorityRemovalQueueFilter, "limit" | "offset" | "alarm">): Prisma.Sql {
  return Prisma.sql`
    ${filter.status ? Prisma.sql`AND r.status = ${filter.status}` : Prisma.sql`AND r.merged_into_id IS NULL`}
    ${filter.pending === undefined ? Prisma.empty : filter.pending ? Prisma.sql`AND ${HAS_PENDING}` : Prisma.sql`AND NOT ${HAS_PENDING}`}
    ${filter.receivedSince ? Prisma.sql`AND r.received_at >= ${filter.receivedSince}` : Prisma.empty}
    ${filter.authorityUnitId ? Prisma.sql`AND r.authority_unit_id = ${filter.authorityUnitId}::uuid` : Prisma.empty}
    ${filter.towType ? Prisma.sql`AND r.tow_type = ${filter.towType}` : Prisma.empty}
    ${filter.occurrenceType ? Prisma.sql`AND r.occurrence_type = ${filter.occurrenceType}` : Prisma.empty}
    ${filter.since ? Prisma.sql`AND r.requested_at >= ${filter.since}` : Prisma.empty}
  `;
}

const CLAIM_ACTIVE_DISPATCH: Prisma.FieldDispatchWhereInput = {
  status: { notIn: ["completed", "cancelled", "failed"] },
};

export function buildRemovalClaimScope(
  tenantId: string,
  yardIds: readonly string[],
): Prisma.AuthorityRemovalRequestWhereInput {
  const yards = { in: [...yardIds] };
  return {
    tenant_id: tenantId,
    OR: [
      { yard_id: yards },
      { yard_id: null, work_order: { is: { tenant_id: tenantId, yard_id: yards } } },
    ],
  };
}

export function buildRemovalClaimEligibility(
  scope: Prisma.AuthorityRemovalRequestWhereInput,
): Prisma.AuthorityRemovalRequestWhereInput {
  return {
    AND: [scope],
    status: { in: ["OPEN", "RECEIVED"] },
    work_order_id: { not: null }, // M-040C-OS: a FK composta prova a ligação à OS da remoção.
    OR: [
      { work_order: null },
      { work_order: { is: {
        status: { not: "cancelled" },
        field_dispatches: { none: CLAIM_ACTIVE_DISPATCH },
      } } },
    ],
  };
}

export async function listRemovalClaimsInTx(
  tx: Prisma.TransactionClient,
  where: Prisma.AuthorityRemovalRequestWhereInput,
  { limit, offset }: AuthorityRemovalClaimsFilter,
): Promise<AuthorityRemovalClaimsPage> {
  const [rows, total] = await Promise.all([
    tx.authorityRemovalRequest.findMany({
      where,
      select: { id: true, work_order_id: true, plate: true, city: true, state: true, address: true, requested_at: true },
      orderBy: [{ requested_at: "asc" }, { id: "asc" }],
      take: limit,
      skip: offset,
    }),
    tx.authorityRemovalRequest.count({ where }),
  ]);
  return {
    items: rows.map((row) => ({
      id: row.id, workOrderId: row.work_order_id!, plate: row.plate, city: row.city,
      state: row.state, address: row.address, requestedAt: row.requested_at,
    })),
    total,
    limit,
    offset,
  };
}

export function readRemovalClaimInTx(
  tx: Prisma.TransactionClient,
  id: string,
  scope: Prisma.AuthorityRemovalRequestWhereInput,
) {
  return tx.authorityRemovalRequest.findFirst({
    where: { id, AND: [scope] },
    select: {
      status: true,
      work_order: { select: {
        id: true,
        status: true,
        field_dispatches: {
          where: CLAIM_ACTIVE_DISPATCH,
          take: 1,
          orderBy: [{ created_at: "desc" }, { id: "desc" }],
          select: {
            id: true, operator_user_id: true, operator_user: { select: { name: true } },
            created_by: true, accepted_at: true, metadata: true,
          },
        },
      } },
    },
  });
}

const ALARM_PAGE_SIZE = 200;

export async function markDispatchedByWorkOrder(
  tx: Prisma.TransactionClient,
  tenantId: string,
  workOrderId: string,
): Promise<number> {
  return tx.$executeRaw`
    UPDATE authority_removal_requests
    SET status = 'DISPATCHED', updated_at = clock_timestamp()
    WHERE tenant_id = ${tenantId}::uuid
      AND work_order_id = ${workOrderId}::uuid
      AND status IN ('OPEN', 'RECEIVED')`;
}

export class PrismaAuthorityRemovalQueueRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async list(actor: AuthorityRemovalQueueActor, filter: AuthorityRemovalQueueFilter): Promise<AuthorityRemovalQueuePage> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const reach = await readEffectiveReachInTx(tx, actor);
      const fromAndWhere = Prisma.sql`
        ${ITEM_FROM}
        WHERE r.tenant_id = ${actor.tenantId}::uuid
          AND ${buildRemovalYardAccessPredicate(reach)}
          ${buildQueueFilter(filter)}
      `;
      const totals = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
        SELECT count(*)::bigint AS total ${fromAndWhere}
      `);
      // Informação nova primeiro; depois os em aberto, do mais antigo ao mais novo; por fim os demais, do mais recente.
      const rows = await tx.$queryRaw<AuthorityRemovalQueueRow[]>(Prisma.sql`
        SELECT ${ITEM_COLUMNS}
        ${fromAndWhere}
        ORDER BY (r.new_info_at IS NOT NULL) DESC, (r.status = 'OPEN') DESC,
                 CASE WHEN r.status = 'OPEN' THEN r.requested_at END ASC, r.requested_at DESC, r.id
        LIMIT ${filter.limit} OFFSET ${filter.offset}
      `);
      return {
        items: rows.map((row) => toAuthorityRemovalQueueItem(row, actor)),
        total: Number(totals[0]?.total ?? 0n),
        limit: filter.limit,
        offset: filter.offset,
        ...(filter.alarm && { alarm: await this.listAlarm(tx, actor.tenantId, reach, filter.alarm.cursor) }),
      };
    }, filter.alarm ? { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } : undefined);
  }

  private async listAlarm(
    tx: Prisma.TransactionClient,
    tenantId: string,
    reach: EffectiveUserAccessScope,
    cursor: AuthorityRemovalAlarmCursor | undefined,
  ): Promise<AuthorityRemovalAlarmPage> {
    let through = cursor?.page?.through;
    if (through === undefined) {
      await lockRemovalAlarmCreation(tx, tenantId, "exclusive");
      const [row] = await tx.$queryRaw<Array<{ boundary: string }>>(Prisma.sql`
        SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS boundary
      `);
      through = row.boundary;
    }
    // A primeira chamada cobre toda a fila e devolve apenas o marco para o próximo intervalo.
    if (cursor === undefined || through <= cursor.since) {
      return { newIds: [], cursor: encodeRemovalAlarmCursor({ since: cursor?.since ?? through }), hasMore: false };
    }

    const page = cursor.page;
    const rows = await tx.$queryRaw<Array<{ id: string; createdAt: string }>>(Prisma.sql`
      SELECT DISTINCT r.id, r.created_at,
             to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
      FROM authority_removal_requests r ${PROCESS_JOIN}
      WHERE r.tenant_id = ${tenantId}::uuid
        AND ${buildRemovalYardAccessPredicate(reach)}
        ${buildQueueFilter({ status: "OPEN" })}
        AND r.created_at >= ${cursor.since}::timestamptz
        AND r.created_at < ${through}::timestamptz
        ${page ? Prisma.sql`AND (r.created_at, r.id) > (${page.createdAt}::timestamptz, ${page.id}::uuid)` : Prisma.empty}
      ORDER BY r.created_at, r.id
      LIMIT ${ALARM_PAGE_SIZE + 1}
    `);
    const ids = rows.slice(0, ALARM_PAGE_SIZE);
    const hasMore = rows.length > ALARM_PAGE_SIZE;
    const last = ids[ids.length - 1];
    const next = hasMore
      ? { since: cursor.since, page: { through, createdAt: last.createdAt, id: last.id } }
      : { since: through };
    return { newIds: ids.map(({ id }) => id), cursor: encodeRemovalAlarmCursor(next), hasMore };
  }

  // `open` = a pessoa abriu o pedido: se ela pode agir, a marca de informação nova sai. Não muda updated_at.
  async find(actor: AuthorityRemovalQueueActor, callId: string, open: boolean): Promise<AuthorityRemovalDetail | undefined> {
    return withTenantRls(this.prismaClient, actor.tenantId, (tx) => this.findInTx(tx, actor, callId, open));
  }

  async findInTx(
    tx: Prisma.TransactionClient, actor: AuthorityRemovalQueueActor, callId: string, open: boolean,
  ): Promise<AuthorityRemovalDetail | undefined> {
    const reach = await readEffectiveReachInTx(tx, actor);
    const rows = await tx.$queryRaw<AuthorityRemovalDetailRow[]>(Prisma.sql`
      SELECT ${ITEM_COLUMNS}, r.legal_basis, r.service_catalog_id, sc.name AS service_name, r.merged_into_id,
             c.agent_name, c.registration_number, r.raw_input, r.joined_entries, r.credential_id
      ${ITEM_FROM}
      WHERE r.tenant_id = ${actor.tenantId}::uuid AND r.id = ${callId}::uuid
        AND ${buildRemovalYardAccessPredicate(reach)}
    `);
    const row = rows[0];
    if (!row) return undefined;
    let visibleMergedId = row.merged_into_id;
    if (visibleMergedId) {
      const principal = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT r.id ${ITEM_FROM}
        WHERE r.tenant_id = ${actor.tenantId}::uuid AND r.id = ${visibleMergedId}::uuid
          AND ${buildRemovalYardAccessPredicate(reach)}`);
      if (principal.length === 0) visibleMergedId = null;
    }
    const joinedEntries = row.joined_entries.filter((entry) => canReadJoinedEntry(reach, entry, { credentialId: row.credential_id }));
    const credentialIds = [...new Set(joinedEntries.map((entry) => entry.credentialId))];
    const credentials = credentialIds.length === 0 ? [] : await tx.$queryRaw<Array<{ id: string; authority_name: string }>>`
      SELECT id, authority_name FROM authority_credentials
      WHERE tenant_id = ${actor.tenantId}::uuid AND id = ANY(${credentialIds}::uuid[])`;
    if (open && actor.canReceive && row.new_info_at !== null && row.joined_entries.length > 0 && joinedEntries.length === row.joined_entries.length) {
      await tx.$executeRaw`
        UPDATE authority_removal_requests SET new_info_at = NULL
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${callId}::uuid AND date_trunc('milliseconds', new_info_at) = ${row.new_info_at}`;
    }
    return toAuthorityRemovalDetail({ ...row, merged_into_id: visibleMergedId, joined_entries: joinedEntries }, new Map(credentials.map((item) => [item.id, item.authority_name])), actor);
  }

  async handoff(actor: AuthorityRemovalQueueActor, callId: string) {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const reach = await readEffectiveReachInTx(tx, actor);
      const rows = await tx.$queryRaw<Array<HandoffCallRow & { call_yard_id: string | null; process_yard_id: string | null }>>(Prisma.sql`
        SELECT ${ITEM_COLUMNS}, r.legal_basis, r.service_catalog_id, sc.name AS service_name,
               r.vehicle_detail->>'kind' AS vehicle_kind, r.vehicle_detail->>'make' AS vehicle_make,
               r.vehicle_detail->>'note' AS vehicle_note,
               r.yard_id AS call_yard_id, ip.yard_id AS process_yard_id
        ${ITEM_FROM}
        WHERE r.tenant_id = ${actor.tenantId}::uuid AND r.id = ${callId}::uuid
      `);
      const row = rows.find((item) => {
        const yards = authorityRemovalReachYards(item.status, item.call_yard_id, item.process_yard_id);
        return yards.length === 0 ? canAccessScopedResource(reach, {}) : yards.some((yardId) => canAccessScopedResource(reach, { yardId }));
      });
      if (!row) return undefined;
      const workOrder = row.work_order_id ? await tx.workOrder.findFirst({
        where: { tenant_id: actor.tenantId, id: row.work_order_id },
        select: { id: true, status: true, mileage_start: true, mileage_end: true, tow_km_to_delivery: true, arrived_at: true, completed_at: true },
      }) : null;
      const dispatch = workOrder ? await tx.fieldDispatch.findFirst({
        where: { tenant_id: actor.tenantId, work_order_id: workOrder.id },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        select: { id: true, status: true, operator_user_id: true, accepted_at: true, on_route_at: true, arrived_at: true, in_service_at: true, completed_at: true },
      }) : null;
      const events = dispatch ? await tx.fieldDispatchEvent.findMany({
        where: { tenant_id: actor.tenantId, dispatch_id: dispatch.id }, orderBy: [{ created_at: "asc" }, { id: "asc" }],
        select: { id: true, event_type: true, from_status: true, to_status: true, actor_user_id: true, created_at: true },
      }) : [];
      return toAuthorityRemovalHandoff(row, actor, workOrder, dispatch, events);
    });
  }

  async options(actor: AuthorityRemovalQueueActor, callId: string): Promise<AuthorityRemovalOptions | undefined> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const reach = await readEffectiveReachInTx(tx, actor);
      const visible = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT r.id ${ITEM_FROM}
        WHERE r.tenant_id = ${actor.tenantId}::uuid AND r.id = ${callId}::uuid
          AND ${buildRemovalYardAccessPredicate(reach)}
      `);
      if (visible.length === 0) return undefined;
      const yardScope = reach.organizationWide ? Prisma.sql`TRUE` : Prisma.sql`id = ANY(${[...reach.yardIds]}::uuid[])`;
      const yards = await tx.$queryRaw<Array<{ id: string; name: string }>>(Prisma.sql`
        SELECT id, name FROM yards
        WHERE tenant_id = ${actor.tenantId}::uuid AND active = true AND ${yardScope} ORDER BY name, id`);
      const services = await tx.$queryRaw<Array<{ id: string; name: string }>>`
        SELECT id, name FROM service_catalog
        WHERE tenant_id = ${actor.tenantId}::uuid AND is_active = true AND custody_profile_id IS NOT NULL ORDER BY name, id`;
      return { yards, services };
    });
  }
}
