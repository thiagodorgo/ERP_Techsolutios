import { Prisma, type PrismaClient } from "@prisma/client";

import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import { assignedToActorOperatorIds } from "../work-orders/work-order.types.js";
import { isWorkOrderUuid } from "../work-orders/work-order.validators.js";
import {
  businessDayStart,
  foldPlate,
  listedDays,
  listedStatuses,
  OVERVIEW_CONCLUDED_STATUSES,
  OVERVIEW_OPEN_STATUSES,
  shiftBusinessDay,
  type ChecklistOverviewRepository,
  type OverviewCubeCell,
  type OverviewDetailRow,
  type OverviewPageRow,
  type OverviewQuery,
  type OverviewScope,
  type OverviewSubject,
  type OverviewWindow,
} from "./checklist-overview.types.js";

// Painel de vistorias no banco. Número fixo de consultas: uma para as contagens, uma para a página (que já traz os
// respondidos das vistorias daquela página) e uma para a linha aberta. Toda junção leva o `tenant_id`, além do RLS.

const UUID_TEXT = "^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$";

/**
 * A vistoria e o que ela cita. `related_entity_id` é texto livre: só vira uuid quando tem a forma de um.
 * O pátio da OS é o gravado nela ou, nas antigas, o padrão da unidade do órgão (`workOrderYardReadWhere`).
 */
const SOURCE = Prisma.sql`
  FROM checklist_runs run
  JOIN checklist_templates template ON template.tenant_id = run.tenant_id AND template.id = run.template_id
  LEFT JOIN LATERAL (
    SELECT CASE WHEN run.related_entity_id ~ ${UUID_TEXT}::text THEN run.related_entity_id::uuid END AS id
  ) entity ON true
  LEFT JOIN work_orders wo ON run.related_entity_type = 'work_order' AND wo.tenant_id = run.tenant_id AND wo.id = entity.id
  LEFT JOIN authority_units unit ON unit.tenant_id = wo.tenant_id AND unit.id = wo.authority_unit_id
  LEFT JOIN impound_processes process
    ON run.related_entity_type = 'impound_process' AND process.tenant_id = run.tenant_id AND process.id = entity.id
  LEFT JOIN yards yard
    ON yard.tenant_id = run.tenant_id AND yard.id = COALESCE(wo.yard_id, unit.default_yard_id, process.yard_id)
  LEFT JOIN LATERAL (
    SELECT COALESCE(
      wo.assigned_operator_id,
      run.completed_by,
      CASE WHEN run.related_entity_type IS DISTINCT FROM 'work_order' THEN run.started_by END
    ) AS id
  ) technician ON true
  LEFT JOIN operator_profiles profile
    ON profile.tenant_id = run.tenant_id AND (profile.id = technician.id OR profile.user_id = technician.id)
  LEFT JOIN users person ON person.tenant_id = run.tenant_id AND person.id = COALESCE(profile.user_id, technician.id)
`;

const uuids = (ids: readonly string[]) => Prisma.sql`${ids.filter(isWorkOrderUuid)}::uuid[]`;

/** Gêmeo de `overviewRowVisible`. O `COALESCE` final fecha o que der nulo: na dúvida, não aparece. */
function visibleSql(scope: OverviewScope): Prisma.Sql {
  const own = Prisma.sql`(run.started_by = ANY(${uuids([scope.actorUserId])}) OR run.completed_by = ANY(${uuids([scope.actorUserId])}))`;
  const field = scope.field ? Prisma.sql`wo.assigned_operator_id = ANY(${uuids(assignedToActorOperatorIds(scope.field))})` : Prisma.sql`true`;
  const yards = scope.yardRead
    ? Prisma.sql`(
        COALESCE(wo.yard_id, unit.default_yard_id) = ANY(${uuids(scope.yardRead.yardIds)})
        OR wo.assigned_operator_id = ANY(${uuids(assignedToActorOperatorIds(scope.yardRead.assignedToActor))})
      )`
    : Prisma.sql`true`;
  const custodyReach = scope.custody
    ? Prisma.sql`(
        process.branch_id = ANY(${uuids(scope.custody.branchIds)})
        OR process.uop_id = ANY(${uuids(scope.custody.branchIds)})
        OR process.yard_id = ANY(${uuids(scope.custody.yardIds)})
        OR process.profile_id = ANY(${uuids(scope.custody.authorityIds)})
      )`
    : Prisma.sql`true`;
  const custodyOwn = scope.field ? own : Prisma.sql`true`;
  const standalone = scope.field ? Prisma.sql`false` : scope.yardRead ? own : Prisma.sql`true`;
  return Prisma.sql`COALESCE(CASE
    WHEN run.related_entity_type = 'work_order' THEN ${field} AND ${yards}
    WHEN run.related_entity_type = 'impound_process' THEN process.id IS NOT NULL AND ${custodyReach} AND ${custodyOwn}
    ELSE ${standalone}
  END, false)`;
}

/** Recorte comum às contagens e à lista: organização, alcance, versão vigente, pátio, técnico e busca. */
function commonSql(tenantId: string, scope: OverviewScope, query: OverviewQuery): Prisma.Sql {
  const conditions = [
    Prisma.sql`run.tenant_id = ${tenantId}::uuid`,
    Prisma.sql`NOT EXISTS (
      SELECT 1 FROM checklist_runs newer
       WHERE newer.tenant_id = run.tenant_id AND newer.reopened_from_run_id = run.id AND newer.status <> 'cancelled'
    )`,
    visibleSql(scope),
  ];
  if (query.yardId !== undefined) {
    conditions.push(Prisma.sql`COALESCE(wo.yard_id, unit.default_yard_id, process.yard_id) = ${query.yardId}::uuid`);
  }
  if (query.technicianId !== undefined) {
    conditions.push(Prisma.sql`${query.technicianId}::text IN (technician.id::text, profile.id::text, profile.user_id::text)`);
  }
  if (query.search !== undefined) conditions.push(searchSql(scope, query.search));
  return Prisma.join(conditions, " AND ");
}

function searchSql(scope: OverviewScope, search: string): Prisma.Sql {
  // `strpos`, e não ILIKE: `%` e `_` digitados são texto.
  const matches = [
    Prisma.sql`strpos(lower(wo.code), lower(${search}::text)) > 0`,
    Prisma.sql`strpos(lower(template.name), lower(${search}::text)) > 0`,
  ];
  const typed = foldPlate(search);
  const plateMatches = (plate: Prisma.Sql) => Prisma.sql`strpos(regexp_replace(upper(${plate}), '[^A-Z0-9]', '', 'g'), ${typed}::text) > 0`;
  if (typed !== "" && scope.plateOnWorkOrder) matches.push(plateMatches(Prisma.sql`wo.service_details->>'plate'`));
  if (typed !== "" && scope.plateOnCustody) matches.push(plateMatches(Prisma.sql`process.vehicle_plate`));
  return Prisma.sql`COALESCE(${Prisma.join(matches, " OR ", "(", ")")}, false)`;
}

/** Abertas de qualquer dia e concluídas nos dias pedidos (seguidos, no fuso de São Paulo). */
function periodSql(days: readonly string[], statuses: readonly string[]): Prisma.Sql {
  const open = OVERVIEW_OPEN_STATUSES.filter((status) => statuses.includes(status));
  const concluded = OVERVIEW_CONCLUDED_STATUSES.filter((status) => statuses.includes(status));
  const [first, last] = [days[0], days.at(-1)];
  const concludedSql =
    first === undefined || last === undefined
      ? Prisma.sql`false`
      : Prisma.sql`(
          run.status = ANY(${concluded}::text[])
          AND run.completed_at >= ${businessDayStart(first).toISOString()}::timestamptz
          AND run.completed_at < ${businessDayStart(shiftBusinessDay(last, 1)).toISOString()}::timestamptz
        )`;
  return Prisma.sql`(run.status = ANY(${open}::text[]) OR ${concludedSql})`;
}

const SORT_MICROS = Prisma.sql`(EXTRACT(EPOCH FROM COALESCE(run.completed_at, run.started_at)) * 1000000)::bigint`;

type PageRecord = {
  run_id: string;
  checklist_name: string;
  type: OverviewPageRow["type"];
  status: OverviewPageRow["status"];
  started_at: Date;
  completed_at: Date | null;
  work_order_id: string | null;
  work_order_code: string | null;
  yard_name: string | null;
  technician_name: string | null;
  sort_micros: string;
  answered: number;
  total: number;
};

type DetailRecord = Omit<PageRecord, "sort_micros" | "answered" | "total"> & {
  related_entity_type: string | null;
  yard_id: string | null;
  service_details: Record<string, unknown> | null;
  process_id: string | null;
  vehicle_plate: string | null;
  vehicle_brand: string | null;
  vehicle_model: string | null;
  vehicle_color: string | null;
};

export class RlsPrismaChecklistOverviewRepository implements ChecklistOverviewRepository {
  constructor(private readonly client: PrismaClient) {}

  async readCube(tenantId: string, scope: OverviewScope, query: OverviewQuery, window: OverviewWindow): Promise<readonly OverviewCubeCell[]> {
    const statuses = [...OVERVIEW_OPEN_STATUSES, ...OVERVIEW_CONCLUDED_STATUSES];
    return withTenantRls(this.client, tenantId, (tx) => tx.$queryRaw<OverviewCubeCell[]>(Prisma.sql`
      SELECT listed.type, listed.status, listed.day, COUNT(*)::int AS total
        FROM (
          SELECT template.type, run.status,
                 CASE WHEN run.status = ANY(${[...OVERVIEW_CONCLUDED_STATUSES]}::text[])
                      THEN to_char(run.completed_at AT TIME ZONE ${BUSINESS_TIMEZONE}::text, 'YYYY-MM-DD') END AS day
          ${SOURCE}
          WHERE ${commonSql(tenantId, scope, query)} AND ${periodSql(window.days, statuses)}
        ) listed
       GROUP BY listed.type, listed.status, listed.day
    `));
  }

  async readPage(tenantId: string, scope: OverviewScope, query: OverviewQuery, window: OverviewWindow): Promise<readonly OverviewPageRow[]> {
    const type = query.type === undefined ? Prisma.empty : Prisma.sql`AND template.type = ${query.type}`;
    const after = query.cursor
      ? Prisma.sql`AND (${SORT_MICROS}, run.id) < (${query.cursor.sortMicros}::bigint, ${query.cursor.runId}::uuid)`
      : Prisma.empty;
    const records = await withTenantRls(this.client, tenantId, (tx) => tx.$queryRaw<PageRecord[]>(Prisma.sql`
      WITH page AS (
        SELECT run.id AS run_id, run.tenant_id, run.template_id, template.name AS checklist_name, template.type, run.status,
               run.started_at, run.completed_at, wo.id AS work_order_id, wo.code AS work_order_code, yard.name AS yard_name,
               COALESCE(profile.full_name, person.name) AS technician_name, ${SORT_MICROS} AS sort_key
        ${SOURCE}
        WHERE ${commonSql(tenantId, scope, query)}
          AND ${periodSql(listedDays(query, window), listedStatuses(query))} ${type} ${after}
        ORDER BY sort_key DESC, run.id DESC
        LIMIT ${query.limit + 1}
      )
      SELECT page.run_id, page.checklist_name, page.type, page.status, page.started_at, page.completed_at, page.work_order_id,
             page.work_order_code, page.yard_name, page.technician_name, page.sort_key::text AS sort_micros,
             counts.answered, counts.total
        FROM page
        CROSS JOIN LATERAL (
          SELECT COUNT(*)::int AS total,
                 (COUNT(*) FILTER (WHERE
                   EXISTS (SELECT 1 FROM checklist_run_answers answer
                            WHERE answer.tenant_id = page.tenant_id AND answer.run_id = page.run_id AND answer.component_id = component.id
                              AND answer.value NOT IN ('null'::jsonb, '""'::jsonb, '[]'::jsonb, '{}'::jsonb))
                   OR EXISTS (SELECT 1 FROM checklist_attachments attachment
                               WHERE attachment.tenant_id = page.tenant_id AND attachment.run_id = page.run_id AND attachment.component_id = component.id)
                   OR EXISTS (SELECT 1 FROM checklist_markers marker
                               WHERE marker.tenant_id = page.tenant_id AND marker.run_id = page.run_id AND marker.component_id = component.id)
                   OR (component.type = 'acknowledgement' AND EXISTS (
                         SELECT 1 FROM checklist_acknowledgements ack WHERE ack.tenant_id = page.tenant_id AND ack.run_id = page.run_id))
                 ))::int AS answered
            FROM checklist_template_components component
           WHERE component.tenant_id = page.tenant_id AND component.template_id = page.template_id AND component.type <> 'comparison'
        ) counts
       ORDER BY page.sort_key DESC, page.run_id DESC
    `));
    return records.map((record) => ({
      runId: record.run_id,
      checklistName: record.checklist_name,
      type: record.type,
      status: record.status,
      startedAt: record.started_at,
      completedAt: record.completed_at ?? undefined,
      workOrderId: record.work_order_id ?? undefined,
      workOrderCode: record.work_order_code ?? undefined,
      yardName: record.yard_name ?? undefined,
      technicianName: record.technician_name ?? undefined,
      answered: record.answered,
      total: record.total,
      sortMicros: record.sort_micros,
    }));
  }

  async findVisible(tenantId: string, scope: OverviewScope, runId: string): Promise<OverviewDetailRow | undefined> {
    if (!isWorkOrderUuid(runId)) return undefined;
    const [record] = await withTenantRls(this.client, tenantId, (tx) => tx.$queryRaw<DetailRecord[]>(Prisma.sql`
      SELECT run.id AS run_id, run.related_entity_type, template.name AS checklist_name, template.type, run.status, run.started_at,
             run.completed_at, wo.id AS work_order_id, wo.code AS work_order_code, wo.service_details, yard.id AS yard_id,
             yard.name AS yard_name, COALESCE(profile.full_name, person.name) AS technician_name,
             process.id AS process_id, process.vehicle_plate, process.vehicle_brand, process.vehicle_model, process.vehicle_color
      ${SOURCE}
      WHERE run.tenant_id = ${tenantId}::uuid AND run.id = ${runId}::uuid AND run.status <> 'cancelled' AND ${visibleSql(scope)}
      LIMIT 1
    `));
    if (!record) return undefined;
    const subject: OverviewSubject =
      record.related_entity_type === "work_order" ? "work_order" : record.related_entity_type === "impound_process" ? "custody" : "standalone";
    return {
      runId: record.run_id,
      subject,
      checklistName: record.checklist_name,
      type: record.type,
      status: record.status,
      startedAt: record.started_at,
      completedAt: record.completed_at ?? undefined,
      workOrderId: record.work_order_id ?? undefined,
      workOrderCode: record.work_order_code ?? undefined,
      yardId: record.yard_id ?? undefined,
      yardName: record.yard_name ?? undefined,
      technicianName: record.technician_name ?? undefined,
      serviceDetails: record.service_details ?? undefined,
      ...(subject === "custody"
        ? {
            processId: record.process_id ?? undefined,
            custodyVehicle: {
              plate: record.vehicle_plate ?? undefined,
              brand: record.vehicle_brand ?? undefined,
              model: record.vehicle_model ?? undefined,
              color: record.vehicle_color ?? undefined,
            },
          }
        : {}),
    };
  }
}
