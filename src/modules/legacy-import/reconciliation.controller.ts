import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { PrismaLegacyReconciliationRepository } from "./reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "./reconciliation.service.js";

export type LegacyReconciliationServiceResolver = () => Promise<LegacyReconciliationService>;

export class LegacyReconciliationController {
  constructor(private readonly resolveService: LegacyReconciliationServiceResolver = createDefaultService) {}

  async get(request: Request) {
    const [service, actor] = await Promise.all([
      this.resolveService(),
      Promise.resolve(requireTenantContext(request)),
    ]);
    return { data: await service.get(actor, readRouteParam(request.params.batchId)) };
  }
}

async function createDefaultService(): Promise<LegacyReconciliationService> {
  const { prisma } = await import("../../database/prisma.js");
  return new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(prisma));
}
