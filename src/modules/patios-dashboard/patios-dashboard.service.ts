import { env } from "../../config/env.js";
import { endOfBusinessDay, parseBusinessDate } from "../../config/business-time.js";
import { getMemoryChargeRepositoryForTests } from "../charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { getMemoryNotificationRepositoryForTests } from "../impound/impound.notifications.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import type { YardRepository } from "../yard/yard.repository.js";
import { getMemoryReleaseRepositoryForTests } from "../release/release.service.js";
import { getMemoryAuctionSettlementRepositoryForTests } from "../auction/auction.settlement.service.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import type { ReportExportFile, ReportExportFormat } from "../reports/report.types.js";
import { buildPatiosStatisticsExport } from "./patios-dashboard.export.js";
import { InMemoryPatiosDashboardRepository, type PatiosDashboardRepository } from "./patios-dashboard.repository.js";
import {
  PatiosDashboardError,
  type PatiosDashboardActorContext,
  type PatiosDashboardPeriodInput,
  type PatiosDashboardSummary,
  type PatiosStatistics,
  type StatisticIndicatorKey,
} from "./patios-dashboard.types.js";

// B-LEG-M13-06 (06a) — exportar estatísticas exige a chave de exportação do módulo de relatórios (§4 do plano;
// RBAC_MATRIX.md: tenant_admin, manager e finance). A leitura do painel continua só com `impound:read` na rota.
const STATISTICS_EXPORT_PERMISSION: Permission = "reports:export";

export type PatiosDashboardQuery = {
  /** Ausente = painel de hoje (estado ATUAL), exatamente o comportamento anterior a este bloco. */
  readonly period?: PatiosDashboardPeriodInput;
  /** Card clicado: filtra a lista analítica (§A3). */
  readonly indicator?: StatisticIndicatorKey;
  /** B-LEG-M01-11 (11a) — grupos 047 + quatro indicadores legados. */
  readonly type?: "situation";
  /** Pátio solicitado (`yardId`): estreitamento adicional das estatísticas dentro do escopo do ator. */
  readonly yardId?: string;
  /** Relógio injetável (padrão da casa: `now: Date = new Date()`), usado por T-30. */
  readonly now?: Date;
};

export type PatiosStatisticsExportQuery = PatiosDashboardQuery & {
  readonly format: ReportExportFormat;
};

export class PatiosDashboardService {
  constructor(
    private readonly repository: PatiosDashboardRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly yards?: Pick<YardRepository, "findYardById">,
  ) {}

  /** "now" fixado UMA VEZ aqui para que overdue/mês-corrente/deadlineAlerts sejam consistentes num único snapshot. */
  async getSummary(actor: PatiosDashboardActorContext, query: PatiosDashboardQuery = {}): Promise<PatiosDashboardSummary> {
    const now = query.now ?? new Date();
    const scope = await this.resolveScope(actor);
    const summary = await this.repository.getSummary({
      tenantId: actor.tenantId,
      now,
      ...(scope.organizationWide
        ? {}
        : {
            allowedYardIds: [...scope.yardIds],
            allowedBranchIds: [...scope.branchIds],
            allowedProfileIds: [...scope.authorityIds],
          }),
    });
    if (!query.period) return summary;
    return {
      ...summary,
      statistics: await this.buildStatistics(actor, query.period, query.indicator, query.type, now, scope, query.yardId),
    };
  }

  private async resolveScope(actor: PatiosDashboardActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) {
      return {
        organizationWide: true,
        branchIds: new Set<string>(),
        yardIds: new Set<string>(),
        teamIds: new Set<string>(),
        authorityIds: new Set<string>(),
      };
    }
    return resolveActorAccessScope(this.accessScopes, actor);
  }

  /**
   * B-LEG-M13-06 (06a) — CSV/XLSX da lista analítica do período + auditoria da exportação. O metadado auditado é o
   * mínimo (§2.8): ator, formato, quantidade de linhas e período — nunca `processId`, placa ou dado pessoal (T-10).
   */
  async exportStatistics(actor: PatiosDashboardActorContext, query: PatiosStatisticsExportQuery): Promise<ReportExportFile> {
    if (!actor.permissions.includes(STATISTICS_EXPORT_PERMISSION)) {
      throw new PatiosDashboardError(
        403,
        "PATIOS_DASHBOARD_FORBIDDEN",
        "statistics_export_forbidden",
        "Exporting yard statistics requires the export permission.",
      );
    }
    if (!query.period) {
      throw new PatiosDashboardError(
        400,
        "PATIOS_DASHBOARD_INVALID_PERIOD",
        "period_required",
        "Exporting yard statistics requires startDate and endDate.",
      );
    }
    const scope = await this.resolveScope(actor);
    const statistics = await this.buildStatistics(actor, query.period, query.indicator, undefined, query.now ?? new Date(), scope, query.yardId);
    const file = buildPatiosStatisticsExport(query.format, statistics.analyticalList);
    await this.repository.recordStatisticsExport({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      metadata: {
        format: query.format,
        record_count: file.rowCount,
        period_start: query.period.startDate,
        period_end: query.period.endDate,
        indicator: query.indicator ?? null,
      },
    });
    return file;
  }

  /**
   * Janela meio-aberta [start, endExclusive) em UTC + o corte do período. `cutoff = min(endExclusive, now)`: com
   * `endDate` no passado o corte é o fim do período (regra literal da Q-M13-06-1); com `endDate` hoje o corte é
   * AGORA, para não contar como vigente uma restrição que só começa mais tarde (Emenda 3 §E3.1, leitura declarada;
   * M21 é a mutação que prova esta linha).
   */
  private async buildStatistics(
    actor: PatiosDashboardActorContext,
    period: PatiosDashboardPeriodInput,
    indicator: StatisticIndicatorKey | undefined,
    type: "situation" | undefined,
    now: Date,
    scope: EffectiveUserAccessScope,
    yardId?: string,
  ): Promise<PatiosStatistics> {
    const { start, endExclusive } = resolveStatisticsWindow(period);
    const cutoff = new Date(Math.min(endExclusive.getTime(), now.getTime()));
    const effectiveScope = yardId ? await this.narrowScopeToYard(actor, scope, yardId) : scope;
    return this.repository.getStatistics({
      tenantId: actor.tenantId,
      startDate: period.startDate,
      endDate: period.endDate,
      start,
      endExclusive,
      cutoff,
      indicator,
      ...((type === undefined ? {} : { analyticsType: type, analyticsNow: now }) as object),
      ...(effectiveScope.organizationWide
        ? {}
        : {
            allowedYardIds: [...effectiveScope.yardIds],
            allowedBranchIds: [...effectiveScope.branchIds],
            allowedProfileIds: [...effectiveScope.authorityIds],
          }),
      ...(yardId ? { requestedYardId: yardId } : {}),
    });
  }

  private async narrowScopeToYard(
    actor: PatiosDashboardActorContext,
    scope: EffectiveUserAccessScope,
    yardId: string,
  ): Promise<EffectiveUserAccessScope> {
    if (!this.yards) {
      throw new PatiosDashboardError(404, "PATIOS_DASHBOARD_YARD_NOT_FOUND", "yard_not_found", "Yard was not found.");
    }
    const yard = await this.yards.findYardById(actor.tenantId, yardId);
    if (!yard || !canAccessScopedResource(scope, { yardId: yard.id, branchId: yard.branchId })) {
      throw new PatiosDashboardError(404, "PATIOS_DASHBOARD_YARD_NOT_FOUND", "yard_not_found", "Yard was not found.");
    }
    return {
      organizationWide: false,
      branchIds: new Set<string>(),
      yardIds: new Set<string>([yard.id]),
      teamIds: new Set<string>(),
      authorityIds: new Set<string>(),
    };
  }
}

/** `start` = startDate 00:00 no fuso de negócio; `endExclusive` = fim do dia de negócio de endDate + 1 ms (janela meio-aberta). */
export function resolveStatisticsWindow(period: PatiosDashboardPeriodInput): { start: Date; endExclusive: Date } {
  const start = parseBusinessDate(period.startDate);
  const endExclusive = new Date(endOfBusinessDay(parseBusinessDate(period.endDate)).getTime() + 1);
  return { start, endExclusive };
}

let memoryRepository: InMemoryPatiosDashboardRepository | undefined;
let defaultServicePromise: Promise<PatiosDashboardService> | undefined;

function getMemoryRepository(): InMemoryPatiosDashboardRepository {
  memoryRepository ??= new InMemoryPatiosDashboardRepository(
    getMemoryImpoundRepositoryForTests(),
    getMemoryYardRepositoryForTests(),
    getMemoryNotificationRepositoryForTests(),
    getMemoryReleaseRepositoryForTests(),
    getMemoryAuctionSettlementRepositoryForTests(),
    // B-LEG-M13-06 (06a) — o ledger é a fonte de "débito em aberto" (Emenda 3 §E3.2); importado, nunca editado.
    getMemoryChargeRepositoryForTests(),
  );
  return memoryRepository;
}

export function createMemoryPatiosDashboardService(): PatiosDashboardService {
  return new PatiosDashboardService(getMemoryRepository(), undefined, getMemoryYardRepositoryForTests());
}

export function getMemoryPatiosDashboardRepositoryForTests(): InMemoryPatiosDashboardRepository {
  return getMemoryRepository();
}

export async function createDefaultPatiosDashboardService(): Promise<PatiosDashboardService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryPatiosDashboardService();
  }
  defaultServicePromise ??= createPrismaPatiosDashboardService();
  return defaultServicePromise;
}

export function resetPatiosDashboardRuntimeForTests(): void {
  defaultServicePromise = undefined;
}

async function createPrismaPatiosDashboardService(): Promise<PatiosDashboardService> {
  const [
    { createPrismaPatiosDashboardRepository },
    { prisma },
    { RlsUserAccessScopeRepository },
    { createPrismaYardRepository },
  ] = await Promise.all([
    import("./patios-dashboard-prisma.repository.js"),
    import("../../database/prisma.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
    import("../yard/yard-prisma.repository.js"),
  ]);
  const repository = await createPrismaPatiosDashboardRepository();
  const yards = await createPrismaYardRepository();
  return new PatiosDashboardService(repository, new RlsUserAccessScopeRepository(prisma), yards);
}
