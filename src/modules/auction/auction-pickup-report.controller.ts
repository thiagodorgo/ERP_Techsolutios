import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultAuctionPickupReportService, type AuctionPickupReportService } from "./auction-pickup-report.service.js";

export type AuctionPickupReportServiceResolver = () => Promise<AuctionPickupReportService>;

export class AuctionPickupReportController {
  constructor(private readonly resolveService: AuctionPickupReportServiceResolver = createDefaultAuctionPickupReportService) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    return { data: await (await this.resolveService()).list(actor, request.query) };
  }
}
