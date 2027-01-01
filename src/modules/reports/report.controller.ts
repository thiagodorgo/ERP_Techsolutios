import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultReportService, type ReportService } from "./report.service.js";
import { parseCashFlowProjectionFilters, parseExportFormat, parseFinancialReportFilters, parseFinancialResultFilters, parseJobId, parsePagination, parseStockReportFilters } from "./report.validators.js";

export type ReportServiceResolver = () => Promise<ReportService>;

export class ReportController {
  constructor(private readonly resolveService: ReportServiceResolver = createDefaultReportService) {}
  async financialResult(request: Request) {
    const filters = parseFinancialResultFilters(request.query as Record<string, unknown>);
    return { data: await (await this.resolveService()).listFinancialResult(requireTenantContext(request), filters) };
  }
  async cashFlowProjection(request: Request) {
    const service = await this.resolveService(); const actor = requireTenantContext(request);
    return { data: await service.listCashFlowProjection(actor, parseCashFlowProjectionFilters(request.query as Record<string, unknown>)) };
  }
  // B-LEG-M04-06 (06a, corte dos itens) — mesmos filtros da série + limit/offset (parsePagination).
  async cashFlowProjectionItems(request: Request) {
    const service = await this.resolveService(); const actor = requireTenantContext(request); const query = request.query as Record<string, unknown>;
    return { data: await service.listCashFlowProjectionItems(actor, parseCashFlowProjectionFilters(query), parsePagination(query)) };
  }
  async listFinancialTitles(request: Request) {
    const service = await this.resolveService(); const actor = requireTenantContext(request); const query = request.query as Record<string, unknown>;
    return { data: await service.listFinancialTitles(actor, parseFinancialReportFilters(query), parsePagination(query)) };
  }
  async listScopes(request: Request) { return { data: await (await this.resolveService()).listScopes(requireTenantContext(request)) }; }
  // B-LEG-M13-03 F1 — estoque em custódia (a rota exige reports:read + reports:money:read).
  async listStock(request: Request) {
    const service = await this.resolveService(); const actor = requireTenantContext(request); const query = request.query as Record<string, unknown>;
    return { data: await service.listStock(actor, parseStockReportFilters(query), parsePagination(query)) };
  }
  async export(request: Request) {
    const service = await this.resolveService(); const actor = requireTenantContext(request); const query = request.query as Record<string, unknown>;
    return service.requestExport(actor, parseFinancialReportFilters(query), parseExportFormat(query.format));
  }
  async getExport(request: Request) { return (await this.resolveService()).getExport(requireTenantContext(request), parseJobId(request.params.exportJobId)); }
}
