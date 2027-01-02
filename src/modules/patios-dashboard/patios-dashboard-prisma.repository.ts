import { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { deriveCompetencia, endOfBusinessDay, parseBusinessDate } from "../../config/business-time.js";
import type { NotificationKind, NotificationStatus, ProcessNotification } from "../impound/impound.notifications.types.js";
import {
  buildImpoundAccessScopeSql,
  buildImpoundAccessScopeWhere,
  type ImpoundAccessScopeFilter,
} from "../impound/impound-prisma.repository.js";
import type { ImpoundStatus } from "../impound/impound.types.js";
import type { PatiosDashboardRepository } from "./patios-dashboard.repository.js";
import { computeDeadlineAlerts, type DeadlineAlertSource } from "./patios-dashboard.notifications.js";
import {
  buildStatisticIndicators,
  countActiveProcesses,
  emptyProcessesByPhase,
  monthKeyOf,
  PHASE_BUCKET_BY_STATUS,
  statisticsMonthKeys,
  toStatisticDate,
  type PatiosDashboardAnalyticsGroup,
  type PatiosDashboardEntriesMonth,
  type PatiosDashboardLegacyCards,
  type PatiosDashboardSummary,
  type PatiosDashboardSummaryInput,
  type PatiosStatistics,
  type PatiosStatisticsInput,
  type StatisticIndicatorKey,
  type StatisticRow,
  type StatisticsExportRecord,
  type StatisticsMonthPoint,
  type YardOccupancySummary,
} from "./patios-dashboard.types.js";
import {
  buildSituationGroups,
  buildTwelveMonthEntries,
  EM_PATIO_DASHBOARD_STATUSES,
  sumTwelveMonthEntries,
} from "./patios-dashboard.analytics.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// Candidatos elegíveis para deadlineAlerts: MESMO filtro de listNotificationCandidates (PR-09, impound.
// notifications-prisma.repository.ts) — t0 setado, rito ainda correndo (não congelado), não suspenso, perfil
// PÚBLICO. Cap defensivo (não escaneia sem limite).
const DEADLINE_CANDIDATE_LIMIT = 200;
const DEADLINE_ALERT_LIMIT = 20;

// B-LEG-M01-11 R3-03 (VOLTA-848): recorte do painel/coorte e das relações de saída. tenant, recorte do ator e
// pátio pedido entram como ELEMENTOS PRÓPRIOS de AND — nunca spread de um objeto que carrega `OR`. O recorte do
// ator vem de `buildImpoundAccessScopeWhere`, que nega explicitamente (`{ id: { in: [] } }`) quando não há grant.
function buildScopedImpoundProcessWhere(
  tenantId: string,
  actorProcessWhere: Prisma.ImpoundProcessWhereInput,
  requestedYardWhere: Prisma.ImpoundProcessWhereInput,
): Prisma.ImpoundProcessWhereInput {
  return { AND: [{ tenant_id: tenantId }, actorProcessWhere, requestedYardWhere] }; // segrecorte:F09 predicate
}

function summaryScope(input: PatiosDashboardSummaryInput): ImpoundAccessScopeFilter {
  return {
    allowedYardIds: input.allowedYardIds,
    allowedBranchIds: input.allowedBranchIds,
    allowedProfileIds: input.allowedProfileIds,
  };
}

function buildYardAccessScopeSql(input: PatiosDashboardSummaryInput): Prisma.Sql {
  if (
    input.allowedYardIds === undefined &&
    input.allowedBranchIds === undefined &&
    input.allowedProfileIds === undefined
  ) {
    return Prisma.empty;
  }
  const conditions: Prisma.Sql[] = [];
  if ((input.allowedYardIds?.length ?? 0) > 0) {
    conditions.push(
      Prisma.sql`y.id IN (${Prisma.join(input.allowedYardIds!.map((id) => Prisma.sql`${id}::uuid`))})`,
    );
  }
  if ((input.allowedBranchIds?.length ?? 0) > 0) {
    conditions.push(
      Prisma.sql`y.branch_id IN (${Prisma.join(input.allowedBranchIds!.map((id) => Prisma.sql`${id}::uuid`))})`,
    );
  }
  if (conditions.length === 0) return Prisma.sql`AND FALSE`;
  return Prisma.sql`AND (${Prisma.join(conditions, " OR ")})`;
}

/**
 * Computa o painel SERVER-SIDE com COUNT/GROUP BY/SELECT sobre as tabelas já existentes (OccupancyService/
 * YardSpot para I1, ProcessNotification para I6, SettlementAllocation para I7) — leitura pura, nenhuma tabela
 * materializada em memória, tudo dentro da tx RLS (RlsPatiosDashboardRepository).
 */
export class PrismaPatiosDashboardRepository implements PatiosDashboardRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async getSummary(input: PatiosDashboardSummaryInput): Promise<PatiosDashboardSummary> {
    const { tenantId, now } = input;
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const actorProcessWhere = buildImpoundAccessScopeWhere(summaryScope(input)) ?? {};
    const processWhere = buildScopedImpoundProcessWhere(tenantId, actorProcessWhere, {});

    const [occupancy, statusGroups, overdueNotifications, releaseQueueDepth, revenueRows, monthRevenueRows, deadlineAlerts] =
      await Promise.all([
        this.computeOccupancy(input),
        this.client.impoundProcess.groupBy({ by: ["status"], where: processWhere, _count: true }),
        this.client.processNotification.count({
          where: { tenant_id: tenantId, status: "DUE", due_at: { lte: now }, process: actorProcessWhere },
        }),
        this.client.impoundRelease.count({
          where: { tenant_id: tenantId, status: { in: ["IN_PROGRESS", "AUTHORIZED"] }, process: actorProcessWhere },
        }),
        this.client.settlementAllocation.groupBy({
          by: ["beneficiary_kind"],
          where: { tenant_id: tenantId, process: actorProcessWhere },
          _sum: { amount: true },
        }),
        this.client.settlementAllocation.aggregate({
          where: { tenant_id: tenantId, created_at: { gte: monthStart }, process: actorProcessWhere },
          _sum: { amount: true },
        }),
        this.computeDeadlineAlerts(input),
      ]);

    const processesByPhase = emptyProcessesByPhase();
    let totalProcesses = 0;
    for (const group of statusGroups) {
      const status = group.status as ImpoundStatus;
      const bucket = PHASE_BUCKET_BY_STATUS[status];
      if (bucket) processesByPhase[bucket] += group._count;
      totalProcesses += group._count;
    }
    const openLots = statusGroups.find((group) => group.status === "LOTTED")?._count ?? 0;

    const grandTotal = revenueRows.reduce((sum, row) => sum + Number(row._sum.amount ?? 0), 0);

    return {
      occupancy,
      totalProcesses,
      activeProcesses: countActiveProcesses(processesByPhase),
      processesByPhase,
      overdueNotifications,
      releaseQueueDepth,
      openLots,
      auctionRevenue: {
        currentMonthTotal: Number(monthRevenueRows._sum.amount ?? 0).toFixed(2),
        grandTotal: grandTotal.toFixed(2),
        byBeneficiary: revenueRows.map((row) => ({
          beneficiaryKind: row.beneficiary_kind,
          totalAmount: Number(row._sum.amount ?? 0).toFixed(2),
        })),
      },
      deadlineAlerts,
    };
  }

  // Ocupação por pátio (I1): raw JOIN yard_spots→yard_areas→yards (o vínculo spot→yard não é direto no schema —
  // passa pela área hierárquica). Fonte IDÊNTICA à que o OccupancyService escreve (yard_spots.status), sem
  // duplicar cálculo.
  private async computeOccupancy(input: PatiosDashboardSummaryInput): Promise<readonly YardOccupancySummary[]> {
    const { tenantId } = input;
    const scopeSql = buildYardAccessScopeSql(input);
    const rows = await this.client.$queryRaw<
      Array<{ yard_id: string; yard_name: string; total: bigint; occupied: bigint; free: bigint; blocked: bigint }>
    >`
      SELECT y.id AS yard_id, y.name AS yard_name,
             COUNT(s.id) AS total,
             COUNT(s.id) FILTER (WHERE s.status = 'OCCUPIED') AS occupied,
             COUNT(s.id) FILTER (WHERE s.status = 'FREE') AS free,
             COUNT(s.id) FILTER (WHERE s.status = 'BLOCKED') AS blocked
      FROM yards y
      LEFT JOIN yard_areas a ON a.tenant_id = y.tenant_id AND a.yard_id = y.id
      LEFT JOIN yard_spots s ON s.tenant_id = a.tenant_id AND s.area_id = a.id
      WHERE y.tenant_id = ${tenantId}::uuid
        ${scopeSql}
      GROUP BY y.id, y.name
      ORDER BY y.name ASC
    `;
    return rows.map((row) => ({
      yardId: row.yard_id,
      yardName: row.yard_name,
      totalSpots: Number(row.total),
      occupiedSpots: Number(row.occupied),
      freeSpots: Number(row.free),
      blockedSpots: Number(row.blocked),
    }));
  }

  // I6 — alertas de prazo REUSANDO o motor puro do PR-09 (computeNotificationSchedule/isNotificationTrailComplete
  // via patios-dashboard.notifications.ts). Candidatos = MESMO filtro de listNotificationCandidates (t0 setado,
  // rito ainda correndo, não suspenso, perfil PÚBLICO); cap defensivo + top-N por due_at.
  private async computeDeadlineAlerts(input: PatiosDashboardSummaryInput) {
    const { tenantId, now } = input;
    const scopeSql = buildImpoundAccessScopeSql(summaryScope(input));
    const rows = await this.client.$queryRaw<
      Array<{ id: string; entered_at: Date; owner_notif_days: number; notice_edict_day: number }>
    >`
      SELECT ip.id, ip.entered_at, ip.regime_owner_notif_days AS owner_notif_days,
             ip.regime_notice_edict_day AS notice_edict_day
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid
        ${scopeSql}
        AND ip.entered_at IS NOT NULL AND ip.frozen_at IS NULL
        AND ip.status <> 'JUDICIAL_HOLD'
        AND ip.regime_scope = 'PUBLIC_AGREEMENT'
      ORDER BY ip.entered_at ASC
      LIMIT ${DEADLINE_CANDIDATE_LIMIT}
    `;
    if (rows.length === 0) return [];

    const notificationRows = await this.client.processNotification.findMany({
      where: { tenant_id: tenantId, process_id: { in: rows.map((row) => row.id) } },
    });
    const notificationsByProcess = new Map<string, ProcessNotification[]>();
    for (const row of notificationRows) {
      const list = notificationsByProcess.get(row.process_id) ?? [];
      list.push({
        id: row.id,
        tenantId: row.tenant_id,
        processId: row.process_id,
        kind: row.kind as NotificationKind,
        status: row.status as NotificationStatus,
        dueAt: row.due_at,
        issuedAt: row.issued_at ?? undefined,
        channel: (row.channel ?? undefined) as ProcessNotification["channel"],
        recipientRef: row.recipient_ref ?? undefined,
        reason: row.reason ?? undefined,
        createdBy: row.created_by ?? undefined,
        updatedBy: row.updated_by ?? undefined,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
      notificationsByProcess.set(row.process_id, list);
    }

    const sources: DeadlineAlertSource[] = rows.map((row) => ({
      processId: row.id,
      enteredAt: row.entered_at,
      profile: { ownerNotifDays: Number(row.owner_notif_days), noticeEdictDay: Number(row.notice_edict_day) },
      notifications: notificationsByProcess.get(row.id) ?? [],
    }));
    return computeDeadlineAlerts(sources, now).slice(0, DEADLINE_ALERT_LIMIT);
  }

  /**
   * B-LEG-M13-06 (06a) — estatísticas do período (Emenda 3 §E3.1/§E3.2). Uma única varredura agregada por fonte:
   *   · coorte/denominador D e a lista analítica: `impound_processes.entered_at` na janela meio-aberta;
   *   · Liberados: `impound_releases.released_at` (status COMPLETED) na janela — a data canônica de saída (E3);
   *   · Renajud/Furto/Pendências: `process_legal_restrictions` ativas NO CORTE e `process_charges` em aberto NO
   *     CORTE, sempre dentro da coorte (nenhum numerador escapa do denominador).
   * Dinheiro sai do banco como `numeric(12,2)::text` — nunca float no caminho (§C3 invariante da casa).
   */
  async getStatistics(input: PatiosStatisticsInput): Promise<PatiosStatistics> {
    const {
      tenantId,
      startDate,
      endDate,
      start,
      endExclusive,
      cutoff,
      indicator,
      analyticsType,
      analyticsNow,
      allowedYardIds,
      allowedBranchIds,
      allowedProfileIds,
      requestedYardId,
    } = input;

    const scope: ImpoundAccessScopeFilter = {
      allowedYardIds,
      allowedBranchIds,
      allowedProfileIds,
    };
    const actorProcessWhere = buildImpoundAccessScopeWhere(scope) ?? {};
    const requestedYardWhere: Prisma.ImpoundProcessWhereInput = requestedYardId ? { yard_id: requestedYardId } : {};
    const scopedWhere = buildScopedImpoundProcessWhere(tenantId, actorProcessWhere, requestedYardWhere);
    const processScopeForJoin = scopedWhere;

    const cohortRows = await this.client.impoundProcess.findMany({
      where: { ...scopedWhere, entered_at: { gte: start, lt: endExclusive } },
      orderBy: [{ entered_at: "asc" }, { id: "asc" }],
      select: {
        id: true,
        vehicle_plate: true,
        entered_at: true,
        status: true,
        vehicle_category: true,
        legal_basis: true,
      },
    });
    const cohortIds = cohortRows.map((row) => row.id);

    const releasedRows = await this.client.impoundRelease.findMany({
      where: {
        tenant_id: tenantId,
        status: "COMPLETED",
        released_at: { gte: start, lt: endExclusive },
        process: processScopeForJoin,
      },
      select: { process_id: true, released_at: true },
    });
    const exitRows = cohortIds.length === 0 ? [] : await this.client.impoundRelease.findMany({
      where: {
        tenant_id: tenantId,
        status: "COMPLETED",
        process_id: { in: cohortIds },
      },
      select: { process_id: true, released_at: true },
    });
    // B-LEG-M01-01a — a saída para outro destino nasce no ato imutável `process_exits`; entra UMA vez na união
    // com `impound_releases.released_at` (data física canônica; nunca status=CLOSED isolado).
    const processExitRows = await this.client.processExit.findMany({
      where: {
        tenant_id: tenantId,
        exit_at: { gte: start, lt: endExclusive },
        process: processScopeForJoin,
      },
      select: { process_id: true, exit_at: true },
    });
    const cohortExitRows = cohortIds.length === 0 ? [] : await this.client.processExit.findMany({
      where: { tenant_id: tenantId, process_id: { in: cohortIds } },
      select: { process_id: true, exit_at: true },
    });

    const exitByProcess = new Map<string, Date>();
    for (const row of [...releasedRows, ...exitRows]) {
      if (!row.released_at) continue;
      const previous = exitByProcess.get(row.process_id);
      if (!previous || row.released_at.getTime() > previous.getTime()) exitByProcess.set(row.process_id, row.released_at);
    }
    for (const row of [...processExitRows, ...cohortExitRows]) {
      const previous = exitByProcess.get(row.process_id);
      if (!previous || row.exit_at.getTime() > previous.getTime()) exitByProcess.set(row.process_id, row.exit_at);
    }
    const releasedInPeriod = new Map<string, Date>();
    for (const row of releasedRows) {
      if (!row.released_at) continue;
      const previous = releasedInPeriod.get(row.process_id);
      if (!previous || row.released_at.getTime() > previous.getTime()) releasedInPeriod.set(row.process_id, row.released_at);
    }
    for (const row of processExitRows) {
      const previous = releasedInPeriod.get(row.process_id);
      if (!previous || row.exit_at.getTime() > previous.getTime()) releasedInPeriod.set(row.process_id, row.exit_at);
    }

    const facts = new Map<string, StatisticsFacts>();
    // E3.2 ("N_F = número de linhas"): a CONTAGEM de Pendências Financeiras é a multiplicidade de linhas da união —
    // `UNION` (sem ALL) devolve exatamente uma linha por processo, e contar linhas (e não o conjunto filtrado) é o
    // que deixa T-23 pegar M22 (`UNION ALL` → 5 linhas / "125.00"). A lista do card segue sem duplicatas (Set).
    let financialPendingRowCount = 0;
    for (const row of await this.loadStatisticsFacts(tenantId, start, endExclusive, cutoff, scope, requestedYardId)) {
      if (row.financial_pending_flag) financialPendingRowCount += 1;
      facts.set(row.process_id, {
        renajud: row.renajud_flag,
        theft: row.theft_flag,
        financing: row.financing_flag,
        financialPending: row.financial_pending_flag,
        blockCode: row.block_code,
        debts: row.debts,
      });
    }

    const idsByIndicator: Record<StatisticIndicatorKey, ReadonlySet<string>> = {
      apprehended: new Set(cohortIds),
      released: new Set(releasedInPeriod.keys()),
      renajud: new Set(cohortIds.filter((processId) => facts.get(processId)?.renajud === true)),
      theft: new Set(cohortIds.filter((processId) => facts.get(processId)?.theft === true)),
      financial_pending: new Set(cohortIds.filter((processId) => facts.get(processId)?.financialPending === true)),
    };
    const selected = indicator ? idsByIndicator[indicator] : idsByIndicator.apprehended;

    const analyticalList: readonly StatisticRow[] = cohortRows
      .filter((row) => selected.has(row.id))
      .map((row) => {
        const fact = facts.get(row.id);
        return {
          processId: row.id,
          plate: row.vehicle_plate ?? "",
          entryDate: toStatisticDate(row.entered_at),
          exitDate: toStatisticDate(exitByProcess.get(row.id)),
          debts: fact?.debts ?? "0.00",
          blockCode: fact?.blockCode ?? null,
          autoCount: null,
          theftFlag: fact?.theft === true,
          renajudFlag: fact?.renajud === true,
          financingFlag: fact?.financing === true,
          status: row.status,
          vehicleType: row.vehicle_category ?? null,
          removalReason: row.legal_basis ?? null,
        };
      });

    const entriesByMonth = new Map<string, number>();
    for (const row of cohortRows) {
      if (!row.entered_at) continue;
      const month = monthKeyOf(row.entered_at);
      entriesByMonth.set(month, (entriesByMonth.get(month) ?? 0) + 1);
    }
    const releasesByMonth = new Map<string, number>();
    for (const releasedAt of releasedInPeriod.values()) {
      const month = monthKeyOf(releasedAt);
      releasesByMonth.set(month, (releasesByMonth.get(month) ?? 0) + 1);
    }
    const monthlySeries: readonly StatisticsMonthPoint[] = statisticsMonthKeys(startDate, endDate).map((month) => ({
      month,
      entries: entriesByMonth.get(month) ?? 0,
      releases: releasesByMonth.get(month) ?? 0,
    }));

    const analytics =
      analyticsType === "situation"
        ? await this.loadSituationAnalytics(tenantId, start, endExclusive, analyticsNow ?? cutoff, scope, requestedYardId)
        : {};

    return {
      periodStart: startDate,
      periodEnd: endDate,
      indicators: buildStatisticIndicators({
        apprehended: cohortIds.length,
        released: releasedInPeriod.size,
        renajud: idsByIndicator.renajud.size,
        theft: idsByIndicator.theft.size,
        financial_pending: financialPendingRowCount,
      }),
      analyticalList,
      monthlySeries,
      ...analytics,
    };
  }

  /**
   * B-LEG-M01-11 (11a) — grupos 047 por situação + quatro indicadores legados + 12 buckets. O grupo do deep link
   * é calculado com a MESMA fronteira da lista paginada (`buildPeriodWhere`): fim do dia com `endOfBusinessDay` e
   * escopo pátio/unidade idêntico (T-09). A janela móvel de 12 meses é independente do período explícito (A-04).
   */
  private async loadSituationAnalytics(
    tenantId: string,
    start: Date,
    endExclusive: Date,
    analyticsNow: Date,
    scope: ImpoundAccessScopeFilter,
    requestedYardId?: string,
  ): Promise<{
    readonly groups: readonly PatiosDashboardAnalyticsGroup[];
    readonly legacyCards: PatiosDashboardLegacyCards;
    readonly twelveMonthEntries: readonly PatiosDashboardEntriesMonth[];
  }> {
    const actorProcessWhere = buildImpoundAccessScopeWhere(scope) ?? {};
    const requestedYardWhere: Prisma.ImpoundProcessWhereInput = requestedYardId ? { yard_id: requestedYardId } : {};
    const scopedWhere = buildScopedImpoundProcessWhere(tenantId, actorProcessWhere, requestedYardWhere);
    const scopeSql = buildImpoundAccessScopeSql(scope);
    const requestedYardSql = requestedYardId
      ? Prisma.sql`AND ip.yard_id = ${requestedYardId}::uuid`
      : Prisma.empty;

    const statusGroups = await this.client.impoundProcess.groupBy({
      by: ["status"],
      where: { ...scopedWhere, entered_at: { gte: start, lt: endExclusive } },
      _count: true,
    });
    const countsByStatus = new Map<ImpoundStatus, number>();
    let total = 0;
    for (const group of statusGroups) {
      const status = group.status as ImpoundStatus;
      countsByStatus.set(status, group._count);
      total += group._count;
    }
    const groups = buildSituationGroups(countsByStatus, total);

    const currentMonth = deriveCompetencia(analyticsNow);
    let twelveYear = Number(currentMonth.slice(0, 4));
    let twelveMonth = Number(currentMonth.slice(5, 7)) - 11;
    while (twelveMonth < 1) {
      twelveMonth += 12;
      twelveYear -= 1;
    }
    const twelveWindowStart = parseBusinessDate(`${twelveYear}-${String(twelveMonth).padStart(2, "0")}-01`);
    const monthRows = await this.client.$queryRaw<Array<{ month: string; entries: number }>>`
      SELECT to_char(ip.entered_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS month, COUNT(*)::int AS entries
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid
        AND ip.entered_at IS NOT NULL
        AND ip.entered_at >= ${twelveWindowStart}
        AND ip.entered_at <= ${endOfBusinessDay(analyticsNow)}
        ${scopeSql}
        ${requestedYardSql}
      GROUP BY 1
    `;
    const countsByMonth = new Map<string, number>();
    for (const row of monthRows) countsByMonth.set(row.month, row.entries);
    const twelveMonthEntries = buildTwelveMonthEntries(countsByMonth, analyticsNow);

    const inYard = await this.client.impoundProcess.count({
      where: { ...scopedWhere, status: { in: [...EM_PATIO_DASHBOARD_STATUSES] } },
    });

    const retiredRows = await this.client.$queryRaw<Array<{ retired: number }>>`
      SELECT COUNT(*)::int AS retired
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid
        ${scopeSql}
        ${requestedYardSql}
        AND (
          EXISTS (SELECT 1 FROM impound_releases ir WHERE ir.tenant_id = ip.tenant_id AND ir.process_id = ip.id AND ir.status = 'COMPLETED' AND ir.released_at IS NOT NULL)
          OR EXISTS (SELECT 1 FROM process_exits pe WHERE pe.tenant_id = ip.tenant_id AND pe.process_id = ip.id)
        )
    `;
    const retired = retiredRows[0]?.retired ?? 0;

    return {
      groups,
      legacyCards: {
        totalEntries12m: sumTwelveMonthEntries(countsByMonth, analyticsNow),
        currentMonthEntries: countsByMonth.get(monthKeyOf(analyticsNow)) ?? 0,
        inYard,
        retired,
      },
      twelveMonthEntries,
    };
  }

  async recordStatisticsExport(record: StatisticsExportRecord): Promise<void> {
    await this.client.auditLog.create({
      data: {
        tenant_id: record.tenantId,
        actor_user_id: record.actorUserId,
        action: "patios.statistics.export.completed",
        entity: "patios_dashboard_statistics",
        metadata: record.metadata as Prisma.InputJsonObject,
      },
    });
  }

  /**
   * Marcas de restrição e débito em aberto NO CORTE, por processo da coorte (Emenda 3 §E3.1/§E3.2).
   * `R_ATIVA_NO_CORTE` = `valid_from < cutoff AND (valid_to IS NULL OR valid_to >= cutoff)` (vigência meio-aberta).
   * `D_ABERTO_NO_CORTE` = linha exigível (REMOVAL/DAILY/ADDITIONAL) criada antes do corte e não quitada no corte;
   * o líquido de cada linha soma os ADJUSTMENT que a apontam lançados antes do corte, com piso 0 por processo —
   * o MESMO valor que `getPublicSummary` devolve quando o corte é `now` (T-27).
   * `UNION` (sem ALL) é o que conta o processo UMA vez na união financiamento ∪ débito em aberto.
   */
  private async loadStatisticsFacts(
    tenantId: string,
    start: Date,
    endExclusive: Date,
    cutoff: Date,
    scope: ImpoundAccessScopeFilter,
    requestedYardId?: string,
  ) {
    const scopeSql = buildImpoundAccessScopeSql(scope);
    const requestedYardSql = requestedYardId
      ? Prisma.sql`AND ip.yard_id = ${requestedYardId}::uuid`
      : Prisma.empty;
    return this.client.$queryRaw<
      Array<{
        process_id: string;
        renajud_flag: boolean;
        theft_flag: boolean;
        financing_flag: boolean;
        financial_pending_flag: boolean;
        debts: string;
        block_code: string | null;
      }>
    >`
      WITH coorte AS (
        SELECT ip.id
        FROM impound_processes ip
        WHERE ip.tenant_id = ${tenantId}::uuid
          AND ip.entered_at >= ${start} AND ip.entered_at < ${endExclusive}
          ${scopeSql}
          ${requestedYardSql}
      ),
      restricao AS (
        SELECT r.process_id, r.type, r.legacy_block_code
        FROM process_legal_restrictions r
        JOIN coorte c ON c.id = r.process_id
        WHERE r.tenant_id = ${tenantId}::uuid
          AND r.valid_from < ${cutoff}
          AND (r.valid_to IS NULL OR r.valid_to >= ${cutoff})
      ),
      marcas AS (
        SELECT r.process_id,
               bool_or(r.type = 'RENAJUD') AS renajud_flag,
               bool_or(r.type = 'THEFT') AS theft_flag,
               min(r.legacy_block_code) AS block_code
        FROM restricao r
        GROUP BY r.process_id
      ),
      financiamento AS (
        SELECT r.process_id
        FROM restricao r
        WHERE r.type = 'FINANCING'
      ),
      debito_aberto AS (
        SELECT pc.process_id,
               SUM(GREATEST(pc.total_amount + COALESCE(ajuste.total, 0) - COALESCE(credito.total, 0), 0))::numeric(12, 2) AS debts
        FROM process_charges pc
        JOIN coorte c ON c.id = pc.process_id
        LEFT JOIN LATERAL (
          SELECT SUM(a.total_amount) AS total
          FROM process_charges a
          WHERE a.tenant_id = pc.tenant_id AND a.process_id = pc.process_id
            AND a.adjustment_of_charge_id = pc.id AND a.created_at < ${cutoff}
        ) ajuste ON TRUE
        -- O crédito atual pode conter recibos posteriores ao corte, inclusive quitação retroativa.
        LEFT JOIN LATERAL (
          SELECT SUM((allocation->>'amountCents')::numeric / 100) FILTER (WHERE r.recorded_at < ${cutoff}) AS total,
                 bool_or(r.recorded_at >= ${cutoff}) AS after_cutoff
          FROM auction_accounting_receipts r
          CROSS JOIN LATERAL jsonb_array_elements(r.snapshot->'allocations') allocation
          WHERE r.tenant_id = pc.tenant_id AND r.process_id = pc.process_id
            AND allocation->>'chargeId' = pc.id::text
        ) credito ON TRUE
        WHERE pc.tenant_id = ${tenantId}::uuid
          AND pc.kind IN ('REMOVAL', 'DAILY', 'ADDITIONAL')
          AND pc.created_at < ${cutoff}
          AND (pc.settled_at IS NULL OR pc.settled_at >= ${cutoff} OR credito.after_cutoff)
          AND pc.total_amount + COALESCE(ajuste.total, 0) - COALESCE(credito.total, 0) > 0
        GROUP BY pc.process_id
      ),
      pendencia AS (
        SELECT u.process_id
        FROM (SELECT process_id FROM financiamento UNION SELECT process_id FROM debito_aberto) u
        ORDER BY u.process_id
      )
      SELECT c.id::text AS process_id,
             COALESCE(m.renajud_flag, FALSE) AS renajud_flag,
             COALESCE(m.theft_flag, FALSE) AS theft_flag,
             (f.process_id IS NOT NULL) AS financing_flag,
             (p.process_id IS NOT NULL) AS financial_pending_flag,
             COALESCE(d.debts, 0)::numeric(12, 2)::text AS debts,
             m.block_code AS block_code
      FROM coorte c
      LEFT JOIN marcas m ON m.process_id = c.id
      LEFT JOIN (SELECT DISTINCT process_id FROM financiamento) f ON f.process_id = c.id
      LEFT JOIN debito_aberto d ON d.process_id = c.id
      LEFT JOIN pendencia p ON p.process_id = c.id
      UNION ALL
      -- Pendência FORA da coorte só existe se o JOIN coorte do debito_aberto for removido (M31): a linha extra
      -- surfaced aqui é o que permite à contagem do numerador (E3.2, "N_F = número de linhas") ver o desvio (T-22).
      SELECT extra.process_id::text, FALSE, FALSE, FALSE, TRUE, '0.00', NULL
      FROM pendencia extra
      WHERE NOT EXISTS (SELECT 1 FROM coorte dentro WHERE dentro.id = extra.process_id)
    `;
  }
}

export class RlsPatiosDashboardRepository implements PatiosDashboardRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  getSummary(input: PatiosDashboardSummaryInput): Promise<PatiosDashboardSummary> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaPatiosDashboardRepository(tx).getSummary(input));
  }

  getStatistics(input: PatiosStatisticsInput): Promise<PatiosStatistics> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaPatiosDashboardRepository(tx).getStatistics(input));
  }

  recordStatisticsExport(record: StatisticsExportRecord): Promise<void> {
    return withTenantRls(this.prismaClient, record.tenantId, (tx) =>
      new PrismaPatiosDashboardRepository(tx).recordStatisticsExport(record),
    );
  }
}

type StatisticsFacts = {
  readonly renajud: boolean;
  readonly theft: boolean;
  readonly financing: boolean;
  readonly financialPending: boolean;
  readonly blockCode: string | null;
  readonly debts: string;
};

export async function createPrismaPatiosDashboardRepository(): Promise<RlsPatiosDashboardRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPatiosDashboardRepository(prisma);
}
