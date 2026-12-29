// B-LEG-M06-08 08g (conserto d16leofix) — controller dos DOIS atos da regularização de venda importada.
import type { Request } from "express";
import type { PrismaClient } from "@prisma/client";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { LegacySaleRegularizationRequestResult, LegacySaleRegularizationResult } from "./legacy-sale-regularization.types.js";
import { LegacySaleRegularizationService } from "./legacy-sale-regularization.service.js";

export type LegacySaleRegularizationClientResolver = () => Promise<PrismaClient>;

export class LegacySaleRegularizationController {
  constructor(private readonly resolveClient: LegacySaleRegularizationClientResolver) {}

  async request(request: Request): Promise<LegacySaleRegularizationRequestResult> {
    const context = requireTenantContext(request);
    const client = await this.resolveClient();
    return new LegacySaleRegularizationService().request(
      client,
      { tenantId: context.tenantId, userId: context.userId, roles: context.roles },
      readRouteParam(request.params.processId),
      (request.body ?? {}) as Record<string, unknown>,
    );
  }

  async approve(request: Request): Promise<LegacySaleRegularizationResult> {
    const context = requireTenantContext(request);
    const client = await this.resolveClient();
    return new LegacySaleRegularizationService().approve(
      client,
      { tenantId: context.tenantId, userId: context.userId, roles: context.roles },
      readRouteParam(request.params.processId),
      (request.body ?? {}) as Record<string, unknown>,
    );
  }
}