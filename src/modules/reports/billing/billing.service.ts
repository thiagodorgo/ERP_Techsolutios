import type { Prisma } from "@prisma/client";

import { env } from "../../../config/env.js";
import { canAccessRequiredYard, resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../../core-saas/repositories/user-access-scope.repository.js";
import { ExportJobStore, ImmediateExportExecutor, type ExportExecutor } from "../report.export-jobs.js";
import { SYNC_EXPORT_LIMIT } from "../report.service.js";
import { ReportError, type ReportExportFormat } from "../report.types.js";
import { buildBillingExport } from "./billing.export.js";
import { buildBillingReport } from "./billing.report.js";
import { PrismaBillingSource } from "./billing.repository.js";
import type { BillingRow, HistoricalBillingRows } from "./billing.types.js";
import type { BillingReportQuery, BillingVehiclesQuery } from "./billing.validators.js";

type MonthlyQuery = Extract<BillingReportQuery, { view: "monthly_dailies" }>;
type BillingActor = { tenantId: string; userId: string; roles?: readonly string[] };
type BillingSeries = readonly { competence: string; total: string }[];

// B-LEG-M13-04 (D-DONO-2712-FATURAMENTO-QUEM-VE) — o relatório de Faturamento (visão vehicles) é dos quatro
// perfis que o dono nomeou, os mesmos do Estoque em custódia: administrador da organização, gestor, financeiro
// e auditor. Predicado ÚNICO: as rotas o aplicam à lista e ao pedido de exportação (report.routes.ts) e o
// download o aplica pela visão persistida no job (getExport). A política de papel é ADICIONAL às permissões
// (reports:read, reports:money:read, reports:export) e ao alcance de dados vigentes; as outras visões conservam
// a política existente.
const BILLING_VEHICLES_VIEW_ROLES: readonly string[] = ["tenant_admin", "manager", "finance", "auditor"];

export function canReadBillingVehiclesView(roles: readonly string[] | undefined): boolean {
  return (roles ?? []).some((role) => BILLING_VEHICLES_VIEW_ROLES.includes(role));
}

export interface BillingSource {
  list(tenantId: string, scope: EffectiveUserAccessScope, query: BillingReportQuery): Promise<readonly BillingRow[]>;
  listHistorical?(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery): Promise<HistoricalBillingRows>;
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
    return this.readReport(actor, query, await resolveEffectiveActorAccessScope(this.scopes, actor), pagination);
  }

  private async readReport(
    actor: BillingActor,
    query: BillingReportQuery,
    scope: EffectiveUserAccessScope,
    pagination?: { limit: number; offset: number },
  ) {
    try {
      if (!scope.organizationWide && ((query.yardId && !scope.yardIds.has(query.yardId)) || (query.branchId && !scope.branchIds.has(query.branchId)))) {
        throw new ReportError(404, "REPORT_NOT_FOUND", "scope_not_found", "Relatório não encontrado.");
      }
      const [current, history] = await Promise.all([
        this.source.list(actor.tenantId, scope, query),
        query.view === "vehicles" ? this.source.listHistorical?.(actor.tenantId, scope, query) : undefined,
      ]);
      const rows = [...current, ...(history?.rows ?? [])]
        .filter((row) => canAccessRequiredYard(scope, row.yardId)
          && (!query.yardId || row.yardId === query.yardId)
          && (!query.branchId || row.branchId === query.branchId))
        .sort((left, right) => (left.date ?? "").localeCompare(right.date ?? "") || left.processId.localeCompare(right.processId));
      const report = buildBillingReport(rows, pagination, {
        view: query.view,
        groupBy: query.view === "vehicles" ? query.groupBy ?? "vehicle" : "vehicle",
        pendingReviewCount: history?.pendingReviewCount,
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
    // B-LEG-M13-04 — a visão viaja com o job para o download revalidar a elegibilidade de papéis.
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
    // B-LEG-M13-04 — a elegibilidade da visão Faturamento vale também no download, decidida pela visão
    // PERSISTIDA no job (jamais por parâmetro do pedido). Job de faturamento sem visão gravada devolve o 404
    // uniforme da exportação para o autor regenerá-lo.
    if (job.view === undefined) throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    if (job.view === "vehicles" && !canReadBillingVehiclesView(actor.roles)) throw new ReportError(403, "FORBIDDEN", "role_required", "Perfil sem acesso ao relatório de Faturamento.");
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
