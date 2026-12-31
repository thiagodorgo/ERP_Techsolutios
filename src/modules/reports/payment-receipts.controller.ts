import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultPaymentReceiptReportService, type PaymentReceiptServiceResolver } from "./payment-receipts.service.js";
import { parseExportFormat, parseJobId, parsePagination, parsePaymentReceiptFilters } from "./report.validators.js";

export class PaymentReceiptReportController {
  constructor(private readonly resolveService: PaymentReceiptServiceResolver = createDefaultPaymentReceiptReportService) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    const filters = parsePaymentReceiptFilters(query);
    const page = parsePagination(query);
    return { data: await (await this.resolveService()).list(actor, filters, page) };
  }

  async export(request: Request) {
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    const filters = parsePaymentReceiptFilters(query);
    const format = parseExportFormat(query.format);
    return (await this.resolveService()).requestExport(actor, filters, format);
  }

  async getExport(request: Request) {
    const actor = requireTenantContext(request);
    const jobId = parseJobId(request.params.exportJobId);
    return (await this.resolveService()).getExport(actor, jobId);
  }
}
