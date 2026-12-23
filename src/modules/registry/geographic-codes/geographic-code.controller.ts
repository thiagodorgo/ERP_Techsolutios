import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../../core-saas/routes/http.js";
import { toGeographicCodeDto, toGeographicCodeListDto } from "./geographic-code.dto.js";
import type { GeographicCodeService } from "./geographic-code.service.js";

export type GeographicCodeServiceResolver = () => Promise<GeographicCodeService>;

export class GeographicCodeController {
  constructor(private readonly resolveService: GeographicCodeServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toGeographicCodeListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "geographic_code.created",
      resourceType: "geographic_code",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, code: item.code },
    });
    return { status: 201, data: toGeographicCodeDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.codeId));
    return { data: toGeographicCodeDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.codeId), body);
    await recordRequestAuditBestEffort(request, {
      action: "geographic_code.updated",
      resourceType: "geographic_code",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, code: item.code },
    });
    return { data: toGeographicCodeDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}