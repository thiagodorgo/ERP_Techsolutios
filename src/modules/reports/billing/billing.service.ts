import type { Prisma } from "@prisma/client";

import { env } from "../../../config/env.js";
import { canAccessRequiredYard, resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../../core-saas/repositories/user-access-scope.repository.js";
import { ExportJobStore, ImmediateExportExecutor, type ExportExecutor } from "../report.export-jobs.js";
import { SYNC_EXPORT_LIMIT } from "../report.service.js";
import { ReportError, type ReportExportFormat } from "../report.types.js";
import { assertBillingReportRole } from "./billing.role-guard.js";
import { buildBillingExport } from "./billing.export.js";
import { buildBillingReport } from "./billing.report.js";
import { PrismaBillingSource } from "./billing.repository.js";
import type { BillingRow, HistoricalBillingRows } from "./billing.types.js";
import type { BillingReportQuery, BillingVehiclesQuery } from "./billing.validators.js";

type MonthlyQuery = Extract<BillingReportQuery, { view: "monthly_dailies" }>;
type BillingActor = { tenantId: string; userId: string; roles?: readonly string[]; permissions?: readonly string[] };
type BillingSeries = readonly { competence: string; total: string }[];


export interface BillingSource {
  list(tenantId: string, scope: EffectiveUserAccessScope, query: BillingReportQuery): Promise<readonly BillingRow[]>;
  listHistorical?(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery): Promise<HistoricalBillingRows>;
  listHistoricalServices?(tenantId: string, scope: EffectiveUserAccessScope, query: Extract<BillingReportQuery, {view:"services"}>): Promise<HistoricalBillingRows>;
  countHistoricalServicesForReview?(
    tenantId: string, scope: EffectiveUserAccessScope, query: Extract<BillingReportQuery, { view: "services" }>,
  ): Promise<number>;
  listMonthlySeries?(tenantId: string, scope: EffectiveUserAccessScope, query: MonthlyQuery): Promise<BillingSeries>;
  listPaymentSeries?(tenantId: string, scope: EffectiveUserAccessScope, query: Exclude<BillingReportQuery, MonthlyQuery>): Promise<BillingSeries>;
  recordExport?(tenantId: string, userId: string, metadata: Prisma.InputJsonObject): Promise<void>;
}

export class BillingReportService {
  constructor(
    private readonly source: BillingSource,
    private readonly scopes: UserAccessScopeReader,
    private readonly jobs = new ExportJobStore(),
    private readonly executor: ExportExecutor = new ImmediateExportExecutor(),
    private readonly syncExportLimit = SYNC_EXPORT_LIMIT,
  ) {}

  async list(actor: BillingActor, query: BillingReportQuery, pagination?: { limit: number; offset: number }) {
    assertBillingReportRole(actor.roles);
    const printIdentity = query.view === "vehicles"
      ? actor.permissions?.includes("parties:read_personal") ? "full" : "masked"
      : undefined;
    return this.readReport(actor, query, await resolveEffectiveActorAccessScope(this.scopes, actor), pagination, printIdentity);
  }

  private async readReport(
    actor: BillingActor,
    query: BillingReportQuery,
    scope: EffectiveUserAccessScope,
    pagination?: { limit: number; offset: number },
    printIdentity?: "full" | "masked",
  ) {
    try {
      if (!scope.organizationWide && ((query.yardId && !scope.yardIds.has(query.yardId)) || (query.branchId && !scope.branchIds.has(query.branchId)))) {
        throw new ReportError(404, "REPORT_NOT_FOUND", "scope_not_found", "Relatório não encontrado.");
      }
      const [current, history, historicalServicesForReview] = await Promise.all([
        this.source.list(actor.tenantId, scope, query),
        query.view === "vehicles" ? this.source.listHistorical?.(actor.tenantId, scope, query) : query.view === "services" ? this.source.listHistoricalServices?.(actor.tenantId,scope,query) : undefined,
        query.view === "services" && !this.source.listHistoricalServices ? this.source.countHistoricalServicesForReview?.(actor.tenantId, scope, query) : undefined,
      ]);
      const rows = [...current, ...(history?.rows ?? [])]
        .filter((row) => canAccessRequiredYard(scope, row.yardId)
          && (!query.yardId || row.yardId === query.yardId)
          && (!query.branchId || row.branchId === query.branchId))
        .sort((left, right) => (left.date ?? "").localeCompare(right.date ?? "") || left.processId.localeCompare(right.processId));
      const report = buildBillingReport(rows, pagination, {
        view: query.view,
        printIdentity,
        groupBy: query.view === "vehicles" ? query.groupBy ?? "vehicle" : "vehicle",
        pendingReviewCount: history?.pendingReviewCount ?? historicalServicesForReview,
      });
      let series12Months: BillingSeries = [];
      if (query.view === "monthly_dailies") {
        if (!this.source.listMonthlySeries) throw billingUnavailable();
        series12Months = await this.source.listMonthlySeries(actor.tenantId, scope, query);
      } else if (this.source.listPaymentSeries) {
        series12Months = await this.source.listPaymentSeries(actor.tenantId, scope, query);
      }
      return { ...report, view: query.view, appliedFilters: { ...query }, series12Months };
    } catch (error) {
      if (error instanceof Error && error.message === "MIXED_CURRENCY") {
        throw new ReportError(409, "MIXED_CURRENCY", "mixed_currency", "O relatório contém mais de uma moeda.");
      }
      throw error;
    }
  }

  async requestExport(actor: BillingActor, query: BillingReportQuery, format: ReportExportFormat) {
    assertBillingReportRole(actor.roles);
    const scope = await resolveEffectiveActorAccessScope(this.scopes, actor);
    const report = await this.readReport(actor, query, scope);
    const build = async () => {
      const file = buildBillingExport(format, report);
      if (!this.source.recordExport) throw billingUnavailable();
      const { view, from, to } = query;
      const metadata: Record<string, Prisma.InputJsonValue> = { report: "billing", view, from, to, format, record_count: file.rowCount };
      if (query.branchId) metadata.branch_id = query.branchId;
      if (query.yardId) metadata.yard_id = query.yardId;
      if (query.view === "services") metadata.service_catalog_id = query.serviceCatalogId;
      if (query.view === "monthly_dailies") metadata.competence = query.competence;
      if (query.view === "vehicles") {
        if (query.orderBy) metadata.order_by = query.orderBy;
        if (query.groupBy) metadata.group_by = query.groupBy;
        if (query.situation) metadata.situation = query.situation;
        if (query.withAdjustment !== undefined) metadata.with_adjustment = query.withAdjustment;
      }
      await this.source.recordExport(actor.tenantId, actor.userId, metadata);
      return file;
    };
    if (report.total <= this.syncExportLimit) return { status: 200, file: await build() };
    const jobId = this.jobs.enqueue(actor.tenantId, actor.userId, "billing", billingScopeKey(scope), query.view);
    this.executor.schedule(async () => {
      try {
        this.jobs.markReady(jobId, await build());
      } catch {
        this.jobs.markFailed(jobId);
      }
    });
    return { status: 202, jobId };
  }

  async getExport(actor: BillingActor, jobId: string) {
    const job = this.jobs.get(jobId, actor, "billing");
    if (!job || job.scopeKey !== billingScopeKey(await resolveEffectiveActorAccessScope(this.scopes, actor))) throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    // O autor precisa regenerar jobs antigos sem visão.
    if (job.view === undefined) throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    assertBillingReportRole(actor.roles);
    if (job.status === "failed") throw billingUnavailable();
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }
}

function billingScopeKey(scope: EffectiveUserAccessScope): string {
  return scope.organizationWide ? "organization" : JSON.stringify([[...scope.yardIds].sort(), [...scope.branchIds].sort()]);
}

function billingUnavailable() {
  return new ReportError(503, "REPORT_UNAVAILABLE", "billing_source_incomplete", "Relatório temporariamente indisponível.");
}

let defaultService: Promise<BillingReportService> | undefined;
export async function createDefaultBillingReportService(): Promise<BillingReportService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw billingUnavailable();
  defaultService ??= import("../../../database/prisma.js").then(({ prisma }) =>
    new BillingReportService(new PrismaBillingSource(prisma, env.LEGACY_M14_CUTOVER_DATE), new RlsUserAccessScopeRepository(prisma)));
  return defaultService;
}
