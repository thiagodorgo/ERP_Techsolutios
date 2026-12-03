import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultReportService, type ReportService } from "./report.service.js";
import { parseExportFormat, parseFinancialReportFilters, parseJobId, parsePagination } from "./report.validators.js";

export type ReportServiceResolver = () => Promise<ReportService>;

export class ReportController {
  constructor(private readonly resolveService: ReportServiceResolver = createDefaultReportService) {}
  async listFinancialTitles(request: Request) {
    const service = await this.resolveService(); const actor = requireTenantContext(request); const query = request.query as Record<string, unknown>;
    return { data: await service.listFinancialTitles(actor, parseFinancialReportFilters(query), parsePagination(query)) };
  }
  async listScopes(request: Request) { return { data: await (await this.resolveService()).listScopes(requireTenantContext(request)) }; }
  async export(request: Request) {
    const service = await this.resolveService(); const actor = requireTenantContext(request); const query = request.query as Record<string, unknown>;
    return service.requestExport(actor, parseFinancialReportFilters(query), parseExportFormat(query.format));
  }
  async getExport(request: Request) { return (await this.resolveService()).getExport(requireTenantContext(request), parseJobId(request.params.exportJobId)); }
}
