import { randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import { parseStockCapDays, stockCappedDueCents, stockDays, stockIntegralDueCents } from "../charging/charge.stock.js";
import { centsToMoney } from "../charging/charge.validators.js";
import { resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { buildReportExport } from "./report.export.js";
import { InMemoryReportRepository, PrismaReportRepository, type ReportRepository } from "./report.repository.js";
import type { FinancialReportFilters, ReportActor, ReportExportFile, ReportExportFormat, StockReportFilters, StockReportItem, StockReportResult } from "./report.types.js";
import { ReportError } from "./report.types.js";

export const SYNC_EXPORT_LIMIT = 10_000;
export const EXPORT_PAGE_SIZE = 2_000;
export const JOB_TTL_MS = 15 * 60_000;

type ExportJob = { tenantId: string; userId: string; status: "queued" | "ready" | "failed"; expiresAt: number; file?: ReportExportFile };

export class ReportService {
  private readonly jobs = new Map<string, ExportJob>();
  constructor(private readonly repository: ReportRepository, private readonly accessScopes?: UserAccessScopeReader) {}

  async listFinancialTitles(actor: ReportActor, filters: FinancialReportFilters, pagination: { limit: number; offset: number }) {
    return this.repository.listFinancialTitles(await this.query(actor, filters, pagination));
  }

  // B-LEG-M13-03 F1 — estoque em custódia com dias e saldo devedor. O saldo integral é o MESMO
  // publicDueCents da guia de débitos; o saldo até o teto é o mesmo laço restrito às DAILY com
  // period_seq <= capDays (tenant_settings, padrão 180); os dias vêm do motor de diárias no asOf
  // min(now, frozen_at) e são calculados SÓ para a página — os totais são sempre do conjunto inteiro
  // (Emenda C747 F2/F4). No recorte fora_do_estoque os itens vêm sem saldos e o envelope zera (F3).
  async listStock(actor: ReportActor, filters: StockReportFilters, pagination: { limit: number; offset: number }, now: Date = new Date()): Promise<StockReportResult> {
    const scope = await this.scope(actor);
    const result = await this.repository.listStock({
      tenantId: actor.tenantId,
      recorte: filters.recorte,
      ...(filters.vehicleTypeId ? { vehicleTypeId: filters.vehicleTypeId } : {}),
      now,
      ...(scope.organizationWide ? {} : { allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds] }),
    });
    const capDays = parseStockCapDays(result.capDaysSetting);
    const outside = filters.recorte === "fora_do_estoque";
    const linesOf = (processId: string) => result.chargesByProcess.get(processId) ?? [];
    let integralCents = 0;
    let cappedCents = 0;
    for (const row of result.processes) {
      const lines = linesOf(row.processId);
      integralCents += stockIntegralDueCents(lines);
      cappedCents += stockCappedDueCents(lines, capDays);
    }
    const items = result.processes.slice(pagination.offset, pagination.offset + pagination.limit).map((row): StockReportItem => {
      const base = { processId: row.processId, plate: row.plate, brand: row.brand, model: row.model, vehicleTypeId: row.vehicleTypeId, vehicleTypeName: row.vehicleTypeName, yardId: row.yardId, yardName: row.yardName, branchId: row.branchId, branchName: row.branchName, enteredAt: row.enteredAt, days: stockDays(row, now), hasActiveExclusion: row.hasActiveExclusion };
      if (outside) return base;
      const lines = linesOf(row.processId);
      return { ...base, integralDue: centsToMoney(stockIntegralDueCents(lines)), cappedDue: centsToMoney(stockCappedDueCents(lines, capDays)) };
    });
    return {
      items,
      total: outside ? 0 : result.processes.length,
      totalIntegral: outside ? "0.00" : centsToMoney(integralCents),
      totalCapped: outside ? "0.00" : centsToMoney(cappedCents),
      limit: pagination.limit,
      offset: pagination.offset,
      currency: result.currency,
    };
  }

  async listScopes(actor: ReportActor) {
    const scope = await this.scope(actor);
    return this.repository.listScopes(actor.tenantId, { organizationWide: scope.organizationWide, branchIds: [...scope.branchIds], yardIds: [...scope.yardIds], authorityIds: [...scope.authorityIds] });
  }

  async requestExport(actor: ReportActor, filters: FinancialReportFilters, format: ReportExportFormat): Promise<{ status: 200; file: ReportExportFile } | { status: 202; jobId: string }> {
    const count = await this.repository.listFinancialTitles(await this.query(actor, filters, { limit: 1, offset: 0 }));
    if (count.total <= SYNC_EXPORT_LIMIT) {
      const file = await this.generate(actor, filters, format, count.total);
      return { status: 200, file };
    }
    const jobId = randomUUID();
    this.jobs.set(jobId, { tenantId: actor.tenantId, userId: actor.userId, status: "queued", expiresAt: Date.now() + JOB_TTL_MS });
    setImmediate(() => { void this.finishJob(jobId, actor, filters, format, count.total); });
    return { status: 202, jobId };
  }

  getExport(actor: ReportActor, jobId: string): { status: 202; jobId: string } | { status: 200; file: ReportExportFile } {
    const job = this.jobs.get(jobId);
    if (!job || job.expiresAt <= Date.now() || job.tenantId !== actor.tenantId || job.userId !== actor.userId) throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    if (job.status === "failed") throw new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed", "Não foi possível gerar a exportação.");
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }

  private async finishJob(jobId: string, actor: ReportActor, filters: FinancialReportFilters, format: ReportExportFormat, total: number): Promise<void> {
    try { const file = await this.generate(actor, filters, format, total); const job = this.jobs.get(jobId); if (job) this.jobs.set(jobId, { ...job, status: "ready", file }); }
    catch { const job = this.jobs.get(jobId); if (job) this.jobs.set(jobId, { ...job, status: "failed" }); }
  }

  private async generate(actor: ReportActor, filters: FinancialReportFilters, format: ReportExportFormat, total: number): Promise<ReportExportFile> {
    const rows = [];
    for (let offset = 0; offset < total; offset += EXPORT_PAGE_SIZE) {
      const page = await this.repository.listFinancialTitles(await this.query(actor, filters, { limit: Math.min(EXPORT_PAGE_SIZE, total - offset), offset }));
      rows.push(...page.items);
    }
    const file = buildReportExport(format, filters, rows);
    await this.repository.recordExport(actor.tenantId, actor.userId, { report: "financial_titles", view: filters.view, date_type: filters.dateType, from: filters.from?.toISOString() ?? null, to_exclusive: filters.toExclusive?.toISOString() ?? null, branch_id: filters.branchId ?? null, yard_id: filters.yardId ?? null, format, record_count: file.rowCount });
    return file;
  }

  private async query(actor: ReportActor, filters: FinancialReportFilters, pagination: { limit: number; offset: number }) {
    const scope = await this.scope(actor);
    if (filters.branchId && !scope.organizationWide && !scope.branchIds.has(filters.branchId)) forbidden();
    if (filters.yardId && !scope.organizationWide && !scope.yardIds.has(filters.yardId)) forbidden();
    return { tenantId: actor.tenantId, ...filters, ...pagination, ...(scope.organizationWide ? {} : { allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds], allowedTeamIds: [...scope.teamIds] }) };
  }

  private scope(actor: ReportActor) {
    if (!this.accessScopes) return Promise.resolve({ organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() });
    return resolveActorAccessScope(this.accessScopes, actor);
  }
}

const memoryRepository = new InMemoryReportRepository(); let defaultServicePromise: Promise<ReportService> | undefined;
export function createMemoryReportService(): ReportService { return new ReportService(memoryRepository); }
export function getMemoryReportRepositoryForTests(): InMemoryReportRepository { return memoryRepository; }
export function resetReportRuntimeForTests(): void { memoryRepository.reset(); defaultServicePromise = undefined; }
export async function createDefaultReportService(): Promise<ReportService> {
  defaultServicePromise ??= env.CORE_SAAS_PERSISTENCE !== "prisma"
    ? Promise.resolve(createMemoryReportService())
    : (async () => { const { prisma } = await import("../../database/prisma.js"); return new ReportService(new PrismaReportRepository(prisma), new RlsUserAccessScopeRepository(prisma)); })();
  return defaultServicePromise;
}

function forbidden(): never { throw new ReportError(403, "FORBIDDEN", "scope_forbidden", "Acesso não permitido."); }
