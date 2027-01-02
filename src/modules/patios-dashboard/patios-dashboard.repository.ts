import type { ImpoundRepository } from "../impound/impound.repository.js";
import type { NotificationRepository } from "../impound/impound.notifications.repository.js";
import type { ImpoundProcess, ImpoundStatus } from "../impound/impound.types.js";
import type { AuctionSettlementRepository } from "../auction/auction.settlement.repository.js";
import type { ChargeRepository } from "../charging/charge.repository.js";
import { dailyNetCents } from "../charging/charge.repository.js";
import { getMemoryAuctionAccountingStoreForTests } from "../auction/auction-accounting.memory.js";
// `centsToMoney` do charging (centavos inteiros → "0.00" canônico, sem float acumulado). O alias evita colidir com o
// helper local histórico deste arquivo (usado pelo getSummary), que não é tocado por este bloco.
import { centsToMoney as centsToCanonicalMoney } from "../charging/charge.validators.js";
import type { ReleaseRepository } from "../release/release.repository.js";
import type { YardRepository } from "../yard/yard.repository.js";
import { canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { computeDeadlineAlerts, type DeadlineAlertSource } from "./patios-dashboard.notifications.js";
import {
  buildSituationGroups,
  buildTwelveMonthEntries,
  buildTwelveMonthKeys,
  EM_PATIO_DASHBOARD_STATUSES,
  sumTwelveMonthEntries,
} from "./patios-dashboard.analytics.js";
import {
  buildStatisticIndicators,
  countActiveProcesses,
  emptyProcessesByPhase,
  monthKeyOf,
  PHASE_BUCKET_BY_STATUS,
  statisticsMonthKeys,
  toStatisticDate,
  type PatiosDashboardSummary,
  type PatiosDashboardSummaryInput,
  type PatiosDashboardAnalyticsGroup,
  type PatiosDashboardEntriesMonth,
  type PatiosDashboardLegacyCards,
  type PatiosStatistics,
  type PatiosStatisticsInput,
  type StatisticIndicatorKey,
  type StatisticRow,
  type StatisticsExportRecord,
  type StatisticsMonthPoint,
  type YardOccupancySummary,
} from "./patios-dashboard.types.js";

export interface PatiosDashboardRepository {
  getSummary(input: PatiosDashboardSummaryInput): Promise<PatiosDashboardSummary>;
  /** B-LEG-M13-06 (06a) — 5 indicadores + lista analítica + série mensal do período pedido. */
  getStatistics(input: PatiosStatisticsInput): Promise<PatiosStatistics>;
  /** Auditoria da exportação de estatísticas (§2.8: metadado mínimo, sem processId/placa/dado pessoal). */
  recordStatisticsExport(record: StatisticsExportRecord): Promise<void>;
}

const RELEASE_IN_PROGRESS_STATUSES: readonly ImpoundStatus[] = ["RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR"];

// Cap defensivo: candidatos varridos por chamada (mesmo espírito do listNotificationCandidates do PR-09 — nunca
// escaneia sem limite). Telas de painel não precisam da população inteira; um cap generoso já cobre qualquer
// tenant de demonstração/teste.
const SCAN_LIMIT = 5000;

/**
 * Computa o painel a partir dos SINGLETONS de memória dos módulos donos de cada fonte (impound/yard/notificações/
 * liberação/liquidação) — SÓ leitura via os métodos públicos já existentes desses repositórios (I1/I6/I7 nunca
 * ganham uma 2ª fonte de verdade aqui). Pensado para o mesmo escopo pequeno dos testes InMemory dos módulos donos.
 */
export class InMemoryPatiosDashboardRepository implements PatiosDashboardRepository {
  /** Registros de exportação de estatísticas (T-10 lê daqui; espelho de `InMemoryReportRepository.audits`). */
  readonly statisticsExports: StatisticsExportRecord[] = [];

  constructor(
    private readonly impound: ImpoundRepository,
    private readonly yard: YardRepository,
    private readonly notifications: NotificationRepository,
    private readonly release?: ReleaseRepository,
    private readonly settlement?: AuctionSettlementRepository,
    private readonly charge?: ChargeRepository,
  ) {}

  async getSummary(input: PatiosDashboardSummaryInput): Promise<PatiosDashboardSummary> {
    const { tenantId, now, allowedYardIds, allowedBranchIds, allowedProfileIds } = input;

    const { items: processes } = await this.impound.listProcesses({
      tenantId,
      limit: SCAN_LIMIT,
      offset: 0,
      ...(allowedYardIds === undefined
        ? {}
        : { allowedYardIds, allowedBranchIds: allowedBranchIds ?? [], allowedProfileIds: allowedProfileIds ?? [] }),
    });

    const processesByPhase = emptyProcessesByPhase();
    for (const process of processes) {
      processesByPhase[PHASE_BUCKET_BY_STATUS[process.status]] += 1;
    }
    const openLots = processes.filter((process) => process.status === "LOTTED").length;

    const occupancy = await this.computeOccupancy(input);

    // overdueNotifications lê DIRETO a materialização I6 (ProcessNotification.status=DUE) — mesma fonte que o
    // sweep do PR-09 escreve. deadlineAlerts (que reusa computeNotificationSchedule/isNotificationTrailComplete)
    // exige o JurisdictionProfile por processo; a variante InMemory (só usada em teste de pequena escala) não tem
    // esse repositório injetado — fica vazio aqui e é o caminho Prisma (produção) que a preenche de verdade.
    let overdueNotifications = 0;
    const deadlineSources: DeadlineAlertSource[] = [];
    for (const process of processes) {
      const notifications = await this.notifications.listNotifications({ tenantId, processId: process.id });
      overdueNotifications += notifications.filter(
        (notification) => notification.status === "DUE" && notification.dueAt.getTime() <= now.getTime(),
      ).length;
    }

    let releaseQueueDepth = 0;
    if (this.release) {
      for (const process of processes) {
        if (!RELEASE_IN_PROGRESS_STATUSES.includes(process.status)) continue;
        if (await this.release.hasActiveRelease(tenantId, process.id)) releaseQueueDepth += 1;
      }
    }

    const byBeneficiary = new Map<string, number>();
    let currentMonthTotalCents = 0;
    let grandTotalCents = 0;
    if (this.settlement) {
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      for (const process of processes) {
        const view = await this.settlement.getByProcess(tenantId, process.id);
        if (!view) continue;
        for (const allocation of view.allocations) {
          const cents = Math.round(Number(allocation.amount) * 100);
          grandTotalCents += cents;
          if (allocation.createdAt.getTime() >= monthStart.getTime()) currentMonthTotalCents += cents;
          byBeneficiary.set(allocation.beneficiaryKind, (byBeneficiary.get(allocation.beneficiaryKind) ?? 0) + cents);
        }
      }
    }

    return {
      occupancy,
      totalProcesses: processes.length,
      activeProcesses: countActiveProcesses(processesByPhase),
      processesByPhase,
      overdueNotifications,
      releaseQueueDepth,
      openLots,
      auctionRevenue: {
        currentMonthTotal: centsToMoney(currentMonthTotalCents),
        grandTotal: centsToMoney(grandTotalCents),
        byBeneficiary: [...byBeneficiary.entries()].map(([beneficiaryKind, cents]) => ({
          beneficiaryKind,
          totalAmount: centsToMoney(cents),
        })),
      },
      deadlineAlerts: computeDeadlineAlerts(deadlineSources, now),
    };
  }

  private async computeOccupancy(input: PatiosDashboardSummaryInput): Promise<readonly YardOccupancySummary[]> {
    const { tenantId, allowedYardIds, allowedBranchIds, allowedProfileIds } = input;
    const scope: EffectiveUserAccessScope = allowedYardIds === undefined
      ? {
          organizationWide: true,
          branchIds: new Set(),
          yardIds: new Set(),
          teamIds: new Set(),
          authorityIds: new Set(),
        }
      : {
          organizationWide: false,
          branchIds: new Set(allowedBranchIds ?? []),
          yardIds: new Set(allowedYardIds),
          teamIds: new Set(),
          authorityIds: new Set(allowedProfileIds ?? []),
        };
    const { items: yards } = await this.yard.listYards({ tenantId, limit: SCAN_LIMIT, offset: 0 });
    const summaries: YardOccupancySummary[] = [];
    for (const yardRow of yards) {
      if (!canAccessScopedResource(scope, { yardId: yardRow.id, branchId: yardRow.branchId })) continue;
      const spots = await this.yard.listSpotsByYard({ tenantId, yardId: yardRow.id });
      summaries.push({
        yardId: yardRow.id,
        yardName: yardRow.name,
        totalSpots: spots.length,
        occupiedSpots: spots.filter((spot) => spot.status === "OCCUPIED").length,
        freeSpots: spots.filter((spot) => spot.status === "FREE").length,
        blockedSpots: spots.filter((spot) => spot.status === "BLOCKED").length,
      });
    }
    return summaries;
  }

  /**
   * B-LEG-M13-06 (06a) — espelho em TS das regras do repositório Prisma (Emenda 3 §E3.1/§E3.2):
   *   · coorte (denominador D) = processos com `enteredAt` em [start, endExclusive);
   *   · Liberados = processos com SAÍDA no período. A data canônica de saída é `impound_releases.released_at`
   *     (E3); em memória a fonte é o `CustodyEvent` type=RELEASE, cujo `occurredAt` é o MESMO instante gravado em
   *     `released_at` na consumação (release.repository.ts:257,262 · release-prisma.repository.ts:308,325);
   *   · restrição ativa no corte = `validFrom < cutoff && (validTo == undefined || validTo >= cutoff)`;
   *   · débito em aberto no corte = linha exigível (kind ≠ ADJUSTMENT) criada antes do corte e não quitada no corte;
   *   · Pendências Financeiras = FINANCIAMENTO ativo no corte ∪ débito em aberto no corte, o processo contado UMA vez.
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
    const { items: allProcesses } = await this.impound.listProcesses({ tenantId, limit: SCAN_LIMIT, offset: 0 });
    const effectiveScope = this.buildEffectiveScope(allowedYardIds, allowedBranchIds, allowedProfileIds);
    const processes: readonly ImpoundProcess[] = (
      await Promise.all(
        allProcesses.map(async (process) =>
          (await this.processIsInScope(tenantId, effectiveScope, process, requestedYardId)) ? process : undefined,
        ),
      )
    ).filter((process): process is ImpoundProcess => process !== undefined);

    const cohort = processes
      .filter((process) => process.enteredAt !== undefined && inWindow(process.enteredAt, start, endExclusive))
      .sort(
        (left, right) =>
          left.enteredAt!.getTime() - right.enteredAt!.getTime() || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      );

    const exitByProcess = new Map<string, Date>();
    const releasedInPeriod = new Map<string, Date>();
    for (const process of processes) {
      const events = await this.impound.listEvents(tenantId, process.id);
      for (const event of events) {
        if (event.type !== "RELEASE") continue;
        const previousExit = exitByProcess.get(process.id);
        if (!previousExit || event.occurredAt.getTime() > previousExit.getTime()) exitByProcess.set(process.id, event.occurredAt);
        if (!inWindow(event.occurredAt, start, endExclusive)) continue;
        const previousRelease = releasedInPeriod.get(process.id);
        if (!previousRelease || event.occurredAt.getTime() > previousRelease.getTime()) {
          releasedInPeriod.set(process.id, event.occurredAt);
        }
      }
      if (process.status === "TRANSFERRED_OUT" && process.frozenAt) {
        if (inWindow(process.frozenAt, start, endExclusive)) {
          const previousRelease = releasedInPeriod.get(process.id);
          if (!previousRelease || process.frozenAt.getTime() > previousRelease.getTime()) {
            releasedInPeriod.set(process.id, process.frozenAt);
          }
        }
        const previousExit = exitByProcess.get(process.id);
        if (!previousExit || process.frozenAt.getTime() > previousExit.getTime()) exitByProcess.set(process.id, process.frozenAt);
      }
    }

    const facts = new Map<string, StatisticFacts>();
    for (const process of cohort) {
      const restrictions = await this.impound.listLegalRestrictions(tenantId, process.id);
      const active = restrictions.filter(
        (restriction) =>
          restriction.validFrom.getTime() < cutoff.getTime() &&
          (restriction.validTo === undefined || restriction.validTo.getTime() >= cutoff.getTime()),
      );
      const blockCodes = active
        .map((restriction) => restriction.legacyBlockCode)
        .filter((code): code is string => typeof code === "string" && code !== "")
        .sort();
      const lines = this.charge ? await this.charge.listCharges({ tenantId, processId: process.id }) : [];
      const receipts = await getMemoryAuctionAccountingStoreForTests().list(tenantId, process.id);
      // paidAmount é o saldo acumulado de hoje. A fotografia usa os recibos registrados antes do corte;
      // uma quitação com receivedAt retroativo só apaga a pendência a partir do registro do recibo.
      const credits = new Map<string, number>();
      const creditedAfterCutoff = new Set<string>();
      for (const receipt of receipts) {
        for (const allocation of receipt.allocations) {
          if (new Date(receipt.recordedAt).getTime() < cutoff.getTime()) {
            credits.set(allocation.chargeId, (credits.get(allocation.chargeId) ?? 0) + allocation.amountCents);
          } else {
            creditedAfterCutoff.add(allocation.chargeId);
          }
        }
      }
      const openLines = lines.filter(
        (line) =>
          line.kind !== "ADJUSTMENT" &&
          line.createdAt.getTime() < cutoff.getTime() &&
          (line.settledAt === undefined || line.settledAt.getTime() >= cutoff.getTime() || creditedAfterCutoff.has(line.id)),
      );
      // Ajustes só entram no líquido se lançados ANTES do corte (M29); o líquido de cada linha vem do MESMO
      // `dailyNetCents` do charging — nunca um segundo cálculo de dinheiro (T-27).
      const adjustmentWindow = lines.filter((line) => line.kind !== "ADJUSTMENT" || line.createdAt.getTime() < cutoff.getTime());
      const unpaid = openLines.map((line) => Math.max(0, dailyNetCents(line.id, adjustmentWindow) - (credits.get(line.id) ?? 0)));
      const cents = unpaid.reduce((total, amount) => total + amount, 0);
      const financing = active.some((restriction) => restriction.type === "FINANCING");
      facts.set(process.id, {
        renajud: active.some((restriction) => restriction.type === "RENAJUD"),
        theft: active.some((restriction) => restriction.type === "THEFT"),
        financing,
        blockCode: blockCodes[0] ?? null,
        debts: centsToCanonicalMoney(Math.max(0, cents)),
        financialPending: financing || unpaid.some((amount) => amount > 0),
      });
    }

    const idsByIndicator: Record<StatisticIndicatorKey, ReadonlySet<string>> = {
      apprehended: new Set(cohort.map((process) => process.id)),
      released: new Set(releasedInPeriod.keys()),
      renajud: new Set(cohort.filter((process) => facts.get(process.id)?.renajud === true).map((process) => process.id)),
      theft: new Set(cohort.filter((process) => facts.get(process.id)?.theft === true).map((process) => process.id)),
      financial_pending: new Set(
        cohort.filter((process) => facts.get(process.id)?.financialPending === true).map((process) => process.id),
      ),
    };
    const selected = indicator ? idsByIndicator[indicator] : idsByIndicator.apprehended;

    const analyticalList: readonly StatisticRow[] = cohort
      .filter((process) => selected.has(process.id))
      .map((process) => {
        const fact = facts.get(process.id);
        return {
          processId: process.id,
          plate: process.vehiclePlate ?? "",
          entryDate: toStatisticDate(process.enteredAt),
          exitDate: toStatisticDate(exitByProcess.get(process.id)),
          debts: fact?.debts ?? centsToCanonicalMoney(0),
          blockCode: fact?.blockCode ?? null,
          autoCount: null,
          theftFlag: fact?.theft === true,
          renajudFlag: fact?.renajud === true,
          financingFlag: fact?.financing === true,
          status: process.status,
          vehicleType: process.vehicleCategory ?? null,
          removalReason: process.legalBasis ?? null,
        };
      });

    const analytics =
      analyticsType === "situation"
        ? this.buildSituationAnalytics(processes, cohort, analyticsNow ?? cutoff, new Set(exitByProcess.keys()))
        : {};

    return {
      periodStart: startDate,
      periodEnd: endDate,
      indicators: buildStatisticIndicators({
        apprehended: cohort.length,
        released: releasedInPeriod.size,
        renajud: idsByIndicator.renajud.size,
        theft: idsByIndicator.theft.size,
        financial_pending: idsByIndicator.financial_pending.size,
      }),
      analyticalList,
      monthlySeries: monthlySeries(startDate, endDate, cohort.map((process) => process.enteredAt), [...releasedInPeriod.values()]),
      ...analytics,
    };
  }

  private buildEffectiveScope(
    allowedYardIds?: readonly string[],
    allowedBranchIds?: readonly string[],
    allowedProfileIds?: readonly string[],
  ): EffectiveUserAccessScope {
    if (allowedYardIds === undefined && allowedBranchIds === undefined && allowedProfileIds === undefined) {
      return {
        organizationWide: true,
        branchIds: new Set<string>(),
        yardIds: new Set<string>(),
        teamIds: new Set<string>(),
        authorityIds: new Set<string>(),
      };
    }
    return {
      organizationWide: false,
      branchIds: new Set(allowedBranchIds ?? []),
      yardIds: new Set(allowedYardIds ?? []),
      teamIds: new Set<string>(),
      authorityIds: new Set(allowedProfileIds ?? []),
    };
  }

  private async processIsInScope(
    tenantId: string,
    effectiveScope: EffectiveUserAccessScope,
    process: ImpoundProcess,
    requestedYardId?: string,
  ): Promise<boolean> {
    if (requestedYardId !== undefined && process.yardId !== requestedYardId) return false;
    const yard = process.yardId ? await this.yard.findYardById(tenantId, process.yardId) : undefined;
    const resourceScope = {
      yardId: process.yardId ?? null,
      branchId: yard?.branchId ?? null,
      authorityId: process.profileId,
    };
    return canAccessScopedResource(effectiveScope, resourceScope);
  }

  private buildSituationAnalytics(
    processes: readonly AnalyticsProcessRow[],
    cohort: readonly AnalyticsProcessRow[],
    now: Date,
    exitedProcessIds: ReadonlySet<string>,
  ): { readonly groups: readonly PatiosDashboardAnalyticsGroup[]; readonly legacyCards: PatiosDashboardLegacyCards; readonly twelveMonthEntries: readonly PatiosDashboardEntriesMonth[] } {
    const countsByStatus = new Map<ImpoundStatus, number>();
    for (const process of cohort) {
      countsByStatus.set(process.status, (countsByStatus.get(process.status) ?? 0) + 1);
    }
    const groups = buildSituationGroups(countsByStatus, cohort.length);

    const currentMonthKey = monthKeyOf(now);
    const countsByMonth = new Map<string, number>();
    for (const month of buildTwelveMonthKeys(now)) countsByMonth.set(month, 0);
    let inYard = 0;
    for (const process of processes) {
      if (EM_PATIO_DASHBOARD_STATUSES.includes(process.status)) inYard += 1;
      if (process.enteredAt) {
        const month = monthKeyOf(process.enteredAt);
        if (countsByMonth.has(month)) countsByMonth.set(month, (countsByMonth.get(month) ?? 0) + 1);
      }
    }
    const retired = processes.filter((process) => exitedProcessIds.has(process.id)).length;
    const twelveMonthEntries = buildTwelveMonthEntries(countsByMonth, now);
    const legacyCards: PatiosDashboardLegacyCards = {
      totalEntries12m: sumTwelveMonthEntries(countsByMonth, now),
      currentMonthEntries: countsByMonth.get(currentMonthKey) ?? 0,
      inYard,
      retired,
    };

    return { groups, legacyCards, twelveMonthEntries };
  }

  async recordStatisticsExport(record: StatisticsExportRecord): Promise<void> {
    this.statisticsExports.push(record);
  }
}

function centsToMoney(cents: number): string {
  return (cents / 100).toFixed(2);
}

type AnalyticsProcessRow = {
  readonly id: string;
  readonly enteredAt?: Date;
  readonly status: ImpoundStatus;
};

type StatisticFacts = {
  readonly renajud: boolean;
  readonly theft: boolean;
  readonly financing: boolean;
  readonly blockCode: string | null;
  readonly debts: string;
  readonly financialPending: boolean;
};

function inWindow(value: Date, start: Date, endExclusive: Date): boolean {
  return value.getTime() >= start.getTime() && value.getTime() < endExclusive.getTime();
}

function monthlySeries(
  startDate: string,
  endDate: string,
  entries: readonly (Date | undefined)[],
  releases: readonly Date[],
): readonly StatisticsMonthPoint[] {
  const entryCount = new Map<string, number>();
  for (const entry of entries) {
    if (!entry) continue;
    const key = monthKeyOf(entry);
    entryCount.set(key, (entryCount.get(key) ?? 0) + 1);
  }
  const releaseCount = new Map<string, number>();
  for (const release of releases) {
    const key = monthKeyOf(release);
    releaseCount.set(key, (releaseCount.get(key) ?? 0) + 1);
  }
  return statisticsMonthKeys(startDate, endDate).map((month) => ({
    month,
    entries: entryCount.get(month) ?? 0,
    releases: releaseCount.get(month) ?? 0,
  }));
}
