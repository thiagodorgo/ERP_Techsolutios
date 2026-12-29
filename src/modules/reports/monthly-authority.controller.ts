import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import {
  createDefaultMonthlyAuthorityService, type MonthlyAuthorityServiceResolver,
} from "./monthly-authority.service.js";
import { parseMonthlyAuthorityFilters } from "./monthly-authority.validators.js";
import { ReportError } from "./report.types.js";
import { parseJobId, parsePagination } from "./report.validators.js";

export class MonthlyAuthorityController {
  constructor(private readonly resolveService: MonthlyAuthorityServiceResolver = createDefaultMonthlyAuthorityService) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const filters = parseMonthlyAuthorityFilters(request.query);
    const page = parsePagination(request.query);
    const service = await this.resolveService();
    return service.list({ kind: "console", actor }, filters, page);
  }

  async export(request: Request) {
    const actor = requireTenantContext(request);
    const filters = parseMonthlyAuthorityFilters(request.query);
    const sessionId = request.actor?.sessionId;
    if (!sessionId) throw new ReportError(403, "FORBIDDEN", "session_required", "Sessão necessária para exportar.");
    return (await this.resolveService()).exportConsole(actor, sessionId, filters);
  }

  async getExport(request: Request) {
    const actor = requireTenantContext(request);
    const jobId = parseJobId(request.params.exportJobId);
    return (await this.resolveService()).getExport({ kind: "console", actor }, jobId);
  }
}
