import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toFinancialInstitutionDto, toFinancialInstitutionListDto } from "./financial-institution.dto.js";
import type { FinancialInstitutionService } from "./financial-institution.service.js";

export type FinancialInstitutionServiceResolver = () => Promise<FinancialInstitutionService>;

export class FinancialInstitutionController {
  constructor(private readonly resolveService: FinancialInstitutionServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);

    return {
      body: toFinancialInstitutionListDto(result),
    };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const institution = await service.create(actor, request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "financial_institution.created",
      resourceType: "financial_institution",
      resourceId: institution.id,
      outcome: "success",
      severity: "info",
      metadata: {
        name: institution.name,
      },
    });

    return {
      status: 201,
      data: toFinancialInstitutionDto(institution),
    };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const institution = await service.get(actor, readRouteParam(request.params.financialInstitutionId));

    return {
      data: toFinancialInstitutionDto(institution),
    };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const institution = await service.update(actor, readRouteParam(request.params.financialInstitutionId), body);

    const deactivating = body.is_active === false || body.isActive === false;

    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "financial_institution.deactivated" : "financial_institution.updated",
      resourceType: "financial_institution",
      resourceId: institution.id,
      outcome: "success",
      severity: "info",
      metadata: {
        name: institution.name,
        isActive: institution.isActive,
      },
    });

    return {
      data: toFinancialInstitutionDto(institution),
    };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
