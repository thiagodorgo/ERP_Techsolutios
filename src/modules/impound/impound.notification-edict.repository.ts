import { Prisma, type PrismaClient } from '@prisma/client';
import { withTenantRls } from '../../database/rls.js';
import type { NoticeEdictRepository, NoticeEdictScope, NoticeEdictSource } from './impound.notification-edict.service.js';
import { parseNotificationEdictMonth } from './impound.notification-edict.validators.js';

export class PrismaNoticeEdictRepository implements NoticeEdictRepository {
  constructor(private readonly client: PrismaClient) {}

  async list(query: NoticeEdictScope & { readonly month: string }): Promise<readonly NoticeEdictSource[]> {
    const { month } = parseNotificationEdictMonth(query.month);
    if (query.unitIds !== undefined && query.unitIds.length === 0) return [];
    if ((query.yardIds !== undefined || query.branchIds !== undefined) &&
        !(query.yardIds?.length || query.branchIds?.length)) return [];
    const scope: Prisma.Sql[] = [];
    if (query.unitIds !== undefined) scope.push(Prisma.sql`wo.authority_unit_id = ANY(${[...query.unitIds]}::uuid[])`);
    if (query.yardIds !== undefined || query.branchIds !== undefined) {
      const parts: Prisma.Sql[] = [];
      if (query.yardIds?.length) parts.push(Prisma.sql`ip.yard_id = ANY(${[...query.yardIds]}::uuid[])`);
      if (query.branchIds?.length) parts.push(Prisma.sql`COALESCE(ip.branch_id, y.branch_id) = ANY(${[...query.branchIds]}::uuid[])`);
      scope.push(Prisma.sql`(${Prisma.join(parts, ' OR ')})`);
    }
    const scopeSql = scope.length ? Prisma.sql`AND ${Prisma.join(scope, ' AND ')}` : Prisma.empty;
    const monthStart = `${month}-01`;
    return withTenantRls(this.client, query.tenantId, (tx) => tx.$queryRaw<NoticeEdictSource[]>`
      SELECT ip.incident_report_number AS "occurrenceNumber",
             to_char(wo.removal_requested_at AT TIME ZONE COALESCE(y.timezone, 'America/Sao_Paulo'), 'YYYY-MM-DD') AS "occurrenceDate",
             ip.owner_name AS owner, fi.name AS creditor,
             (ip.financial_institution_id IS NOT NULL OR EXISTS (
               SELECT 1 FROM process_legal_restrictions r
               WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id
                 AND r.type = 'FINANCING'
                 AND r.valid_from < CURRENT_TIMESTAMP
                 AND (r.valid_to IS NULL OR r.valid_to >= CURRENT_TIMESTAMP)
             )) AS "hasLien",
             ip.vehicle_plate AS plate, ip.vehicle_chassis AS chassis,
             ip.vehicle_brand AS brand, ip.vehicle_model AS model, ip.vehicle_color AS color
      FROM process_notifications n
      JOIN impound_processes ip ON ip.tenant_id = n.tenant_id AND ip.id = n.process_id
      LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
      LEFT JOIN work_orders wo ON wo.tenant_id = ip.tenant_id AND wo.id = ip.service_order_id
      LEFT JOIN financial_institutions fi ON fi.tenant_id = ip.tenant_id AND fi.id = ip.financial_institution_id
      WHERE n.tenant_id = ${query.tenantId}::uuid
        AND n.kind = 'COMPLEMENTARY_EDICT'
        AND n.status IN ('DUE', 'ISSUED')
        AND date_trunc('month', n.due_at AT TIME ZONE COALESCE(y.timezone, 'America/Sao_Paulo')) = ${monthStart}::timestamp
        ${scopeSql}
      ORDER BY n.due_at ASC, regexp_replace(upper(coalesce(ip.vehicle_plate, '')), '[^0-9A-Z]', '', 'g') ASC, n.id ASC
    `);
  }
}
