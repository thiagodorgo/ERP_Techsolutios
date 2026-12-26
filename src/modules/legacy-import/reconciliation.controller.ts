import type { Request } from "express";
import type { PrismaClient } from "@prisma/client";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { PrismaLegacyM10ParityRepository } from "./reconciliation-m10-parity-prisma.repository.js";
import { LegacyM10ParityService } from "./reconciliation-m10-parity.service.js";
import { PrismaLegacyReconciliationRepository } from "./reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "./reconciliation.service.js";

export type LegacyReconciliationServiceResolver = () => Promise<LegacyReconciliationService>;
export type LegacyM10ParityServiceResolver = () => Promise<Pick<LegacyM10ParityService, "generate">>;

export class LegacyReconciliationController {
  constructor(
    private readonly resolveService: LegacyReconciliationServiceResolver = createDefaultService,
    private readonly resolveM10Service: LegacyM10ParityServiceResolver = createDefaultM10Service,
  ) {}

  async get(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    return { data: await service.get(actor, readRouteParam(request.params.batchId), request.query.version) };
  }

  async generateM10(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveM10Service();
    return { data: await service.generate(actor, readRouteParam(request.params.batchId), request.body) };
  }
}

export function createLegacyReconciliationService(client: PrismaClient): LegacyReconciliationService {
  return new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(client), new RlsUserAccessScopeRepository(client));
}

async function createDefaultService(): Promise<LegacyReconciliationService> {
  const { prisma } = await import("../../database/prisma.js");
  return createLegacyReconciliationService(prisma);
}

async function createDefaultM10Service(): Promise<LegacyM10ParityService> {
  const { prisma } = await import("../../database/prisma.js");
  return new LegacyM10ParityService(new PrismaLegacyM10ParityRepository(prisma));
}
