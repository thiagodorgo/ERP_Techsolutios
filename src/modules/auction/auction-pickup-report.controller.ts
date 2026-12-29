import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultAuctionPickupExportJobs, type AuctionPickupExportJobs } from "./auction-pickup-report.jobs.js";
import { createDefaultAuctionPickupReportService, type AuctionPickupReportService } from "./auction-pickup-report.service.js";
import { AuctionError } from "./auction.types.js";

export type AuctionPickupReportServiceResolver = () => Promise<AuctionPickupReportService>;

export class AuctionPickupReportController {
  private exportJobs?: Promise<AuctionPickupExportJobs>;

  constructor(
    private readonly resolveService: AuctionPickupReportServiceResolver = createDefaultAuctionPickupReportService,
    private readonly resolveExportJobs = createDefaultAuctionPickupExportJobs,
  ) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    return { data: await (await this.resolveService()).list(actor, request.query) };
  }

  async requestExport(request: Request) {
    const actor = this.requireSession(request);
    const { format, show_chassis: showChassis, ...filters } = request.query;
    if (showChassis !== undefined && showChassis !== "true" && showChassis !== "false") {
      throw new AuctionError(400, "BAD_REQUEST", "invalid_show_chassis", "Seleção inválida da coluna de chassi.");
    }
    const { jobId } = await (await this.jobs()).requestExport(actor, filters, format, { showChassis: showChassis === "true" });
    return { status: 202, data: { status: "queued", export_job_id: jobId } };
  }

  async getExport(request: Request) {
    const actor = this.requireSession(request);
    const jobId = String(request.params.exportJobId);
    const result = await (await this.jobs()).getExport(actor, jobId);
    if (!result) throw new AuctionError(404, "NOT_FOUND", "not_found", "Exportação não encontrada.");
    return result;
  }

  private jobs() {
    this.exportJobs ??= this.resolveExportJobs().catch((error) => {
      this.exportJobs = undefined;
      throw error;
    });
    return this.exportJobs;
  }

  private requireSession(request: Request) {
    if (request.actor?.authType !== "jwt") {
      throw new AuctionError(403, "FORBIDDEN", "permission_required", "A exportação exige uma sessão autenticada.");
    }
    return requireTenantContext(request);
  }
}
