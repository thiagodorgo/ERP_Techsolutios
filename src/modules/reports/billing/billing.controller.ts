import type { Request } from "express";

import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { ReportError } from "../report.types.js";
import { parseExportFormat, parseJobId, parsePagination } from "../report.validators.js";
import { createDefaultBillingReportService, type BillingReportService } from "./billing.service.js";
import { parseBillingReportQuery } from "./billing.validators.js";

export type BillingReportServiceResolver = () => Promise<BillingReportService>;

export class BillingReportController {
  constructor(private readonly resolveService: BillingReportServiceResolver = createDefaultBillingReportService) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    const filters = parseFilters(query);
    const page = parsePagination(query);
    return { data: await (await this.resolveService()).list(actor, filters, page) };
  }

  async export(request: Request) {
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    const filters = parseFilters(query);
    const format = parseExportFormat(query.format);
    return (await this.resolveService()).requestExport(actor, filters, format);
  }

  async getExport(request: Request) {
    const actor = requireTenantContext(request);
    const id = parseJobId(request.params.exportJobId);
    return (await this.resolveService()).getExport(actor, id);
  }
}

function parseFilters(query: Record<string, unknown>) {
  try {
    return parseBillingReportQuery(query);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "INVALID_BILLING_QUERY") throw error;
    throw new ReportError(400, "INVALID_REPORT_QUERY", "billing_query_invalid", "Filtros inválidos.");
  }
}
