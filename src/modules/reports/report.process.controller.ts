import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultProcessReportService, type ProcessReportService } from "./report.process.service.js";
import { parseExportFormat, parseJobId, parsePagination, parseProcessReportFilters, parseRemovalsFilters } from "./report.process.validators.js";
import { ProcessSheetReport } from "./report.process-sheet.js";

export type ProcessReportServiceResolver = () => Promise<ProcessReportService>;

export class ProcessReportController {
  constructor(
    private readonly resolveService: ProcessReportServiceResolver = createDefaultProcessReportService,
    private readonly sheet = new ProcessSheetReport(),
  ) {}

  async processMovements(request: Request) {
    const service = await this.resolveService();
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    return { data: await service.queryMovements(actor, parseProcessReportFilters(query), parsePagination(query)) };
  }

  async removals(request: Request) {
    const service = await this.resolveService();
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    return { data: await service.queryRemovals(actor, parseRemovalsFilters(query), parsePagination(query)) };
  }

  async exportProcessMovements(request: Request) {
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    if (query.profile === "process_sheet") return this.sheet.request(actor, query);
    const service = await this.resolveService();
    return service.exportReport(actor, parseProcessReportFilters(query), parseExportFormat(query.format), "process_movements");
  }

  async exportRemovals(request: Request) {
    const service = await this.resolveService();
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    return service.exportReport(actor, parseRemovalsFilters(query), parseExportFormat(query.format), "removals");
  }

  async getProcessMovementsExport(request: Request) {
    if (request.query.profile === "process_sheet") return this.sheet.get(requireTenantContext(request), parseJobId(request.params.exportJobId));
    return (await this.resolveService()).getExport(requireTenantContext(request), parseJobId(request.params.exportJobId), "process_movements");
  }

  async getRemovalsExport(request: Request) {
    return (await this.resolveService()).getExport(requireTenantContext(request), parseJobId(request.params.exportJobId), "removals");
  }
}
