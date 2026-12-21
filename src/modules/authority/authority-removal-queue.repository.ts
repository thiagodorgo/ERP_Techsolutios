import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { resolveActorAccessScope, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { toAuthorityRemovalQueueItem, type AuthorityRemovalQueueRow } from "./authority-removal-queue.dto.js";
import type {
  AuthorityRemovalQueueActor,
  AuthorityRemovalQueueFilter,
  AuthorityRemovalQueuePage,
} from "./authority-removal-queue.types.js";

function buildRemovalYardAccessPredicate(
  scope: EffectiveUserAccessScope,
  callYardColumn: "r.yard_id",
  processYardColumn: "ip.yard_id",
): Prisma.Sql {
  void callYardColumn;
  void processYardColumn;
  if (scope.organizationWide) return Prisma.sql`TRUE`;
  const yardIds = [...scope.yardIds];
  if (yardIds.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`(r.yard_id = ANY(${yardIds}::uuid[]) OR ip.yard_id = ANY(${yardIds}::uuid[]))`;
}

function buildQueueFilter(filter: AuthorityRemovalQueueFilter): Prisma.Sql {
  return Prisma.sql`
    ${filter.status ? Prisma.sql`AND r.status = ${filter.status}` : Prisma.empty}
    ${filter.authorityUnitId ? Prisma.sql`AND r.authority_unit_id = ${filter.authorityUnitId}::uuid` : Prisma.empty}
    ${filter.towType ? Prisma.sql`AND r.tow_type = ${filter.towType}` : Prisma.empty}
    ${filter.occurrenceType ? Prisma.sql`AND r.occurrence_type = ${filter.occurrenceType}` : Prisma.empty}
    ${filter.since ? Prisma.sql`AND r.requested_at >= ${filter.since}` : Prisma.empty}
  `;
}

export class PrismaAuthorityRemovalQueueRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async list(actor: AuthorityRemovalQueueActor, filter: AuthorityRemovalQueueFilter): Promise<AuthorityRemovalQueuePage> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const scope = await resolveActorAccessScope(
        { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) },
        actor,
      );
      const yardAccessPredicate = buildRemovalYardAccessPredicate(scope, "r.yard_id", "ip.yard_id");
      const queueFilter = buildQueueFilter(filter);
      const fromAndWhere = Prisma.sql`
        FROM authority_removal_requests r
        LEFT JOIN impound_processes ip
          ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id
        LEFT JOIN yards y
          ON y.tenant_id = r.tenant_id AND y.id = COALESCE(r.yard_id, ip.yard_id)
        WHERE r.tenant_id = ${actor.tenantId}::uuid
          AND ${yardAccessPredicate}
          ${queueFilter}
      `;
      const totals = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
        SELECT count(*)::bigint AS total ${fromAndWhere}
      `);
      const rows = await tx.$queryRaw<AuthorityRemovalQueueRow[]>(Prisma.sql`
        SELECT r.id, r.plate, r.status, r.requested_at, r.received_at, r.authority_unit_id,
               r.tow_type, r.occurrence_type, r.city, r.state, r.address, r.vehicle_quantity,
               r.work_order_id, COALESCE(r.yard_id, ip.yard_id) AS yard_id, y.name AS yard_name
        ${fromAndWhere}
        ORDER BY r.requested_at DESC, r.id DESC
        LIMIT ${filter.limit} OFFSET ${filter.offset}
      `);
      return {
        items: rows.map(toAuthorityRemovalQueueItem),
        total: Number(totals[0]?.total ?? 0n),
        limit: filter.limit,
        offset: filter.offset,
      };
    });
  }
}
