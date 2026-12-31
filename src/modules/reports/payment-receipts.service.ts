import { env } from "../../config/env.js";
import { resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { buildPaymentReceiptsExport } from "./payment-receipts.export.js";
import { buildPaymentReceiptReport } from "./payment-receipts.report.js";
import type { PaymentReceiptFilters, PaymentReceiptSource } from "./payment-receipts.types.js";
import { ExportJobStore, ImmediateExportExecutor, type ExportExecutor } from "./report.export-jobs.js";
import { SYNC_EXPORT_LIMIT } from "./report.service.js";
import { ReportError, type ReportActor, type ReportExportFormat } from "./report.types.js";

export class PaymentReceiptReportService {
  constructor(
    private readonly source: PaymentReceiptSource,
    private readonly scopes: UserAccessScopeReader,
    private readonly jobs = new ExportJobStore(),
    private readonly executor: ExportExecutor = new ImmediateExportExecutor(),
    private readonly syncExportLimit = SYNC_EXPORT_LIMIT,
  ) {}

  async list(actor: ReportActor, filters: PaymentReceiptFilters, pagination: { readonly limit: number; readonly offset: number }) {
    const { items, ...report } = await this.report(actor, filters, await this.scope(actor));
    const { limit, offset } = pagination;
    return { items: items.slice(offset, offset + limit), total: items.length, limit, offset, period: { from: filters.from, to: filters.to }, ...report };
  }

  async requestExport(actor: ReportActor, filters: PaymentReceiptFilters, format: ReportExportFormat) {
    const scope = await this.scope(actor);
    const report = await this.report(actor, filters, scope);
    const build = async () => {
      const file = buildPaymentReceiptsExport(format, report, filters);
      const { from, to, branchId, yardId, recipientId, method, status } = filters;
      await this.source.recordExport(actor.tenantId, actor.userId, {
        report: "payment_receipts", format, from, to, record_count: file.rowCount,
        ...(branchId ? { branch_id: branchId } : {}), ...(yardId ? { yard_id: yardId } : {}), ...(recipientId ? { recipient_id: recipientId } : {}),
        ...(method ? { method } : {}), ...(status ? { status } : {}),
      });
      return file;
    };
    if (report.items.length <= this.syncExportLimit) return { status: 200, file: await build() };
    const jobId = this.jobs.enqueue(actor.tenantId, actor.userId, "payment_receipts", scopeKey(scope, actor));
    this.executor.schedule(async () => {
      try {
        this.jobs.markReady(jobId, await build());
      } catch {
        this.jobs.markFailed(jobId);
      }
    });
    return { status: 202, jobId };
  }

  /** O arquivo pronto só sai para quem o pediu e enquanto o alcance e a leitura de nomes forem os mesmos do pedido. */
  async getExport(actor: ReportActor, jobId: string) {
    const job = this.jobs.get(jobId, actor, "payment_receipts");
    if (!job || job.scopeKey !== scopeKey(await this.scope(actor), actor)) {
      throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    }
    if (job.status === "failed") throw new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed", "Não foi possível gerar a exportação.");
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }

  private scope(actor: ReportActor) {
    return resolveEffectiveActorAccessScope(this.scopes, actor);
  }

  private async report(actor: ReportActor, filters: PaymentReceiptFilters, scope: EffectiveUserAccessScope) {
    // Pátio fora do alcance não casa linha nenhuma: a resposta é igual à de um pátio inexistente.
    const dataset = await this.source.read({ ...filters, tenantId: actor.tenantId, ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds] }) });
    return buildPaymentReceiptReport(dataset, { status: filters.status, readPersonal: actor.permissions.includes("parties:read_personal") });
  }
}

function scopeKey(scope: EffectiveUserAccessScope, actor: ReportActor): string {
  return JSON.stringify([actor.permissions.includes("parties:read_personal"), scope.organizationWide ? "organization" : [...scope.yardIds].sort()]);
}

export type PaymentReceiptServiceResolver = () => Promise<PaymentReceiptReportService>;
let defaultService: Promise<PaymentReceiptReportService> | undefined;
export async function createDefaultPaymentReceiptReportService(): Promise<PaymentReceiptReportService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new ReportError(503, "REPORT_UNAVAILABLE", "payment_receipts_unavailable", "Relatório temporariamente indisponível.");
  }
  defaultService ??= Promise.all([import("../../database/prisma.js"), import("./payment-receipts.repository.js")]).then(([{ prisma }, { PrismaPaymentReceiptSource }]) =>
    new PaymentReceiptReportService(new PrismaPaymentReceiptSource(prisma), new RlsUserAccessScopeRepository(prisma)));
  return defaultService;
}
