import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toHolidayDto, toHolidayListDto } from "./holidays.dto.js";
import type { HolidayService } from "./holidays.service.js";

export type HolidayServiceResolver = () => Promise<HolidayService>;

export class HolidayController {
  constructor(private readonly resolveService: HolidayServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toHolidayListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "holiday.created",
      resourceType: "holiday",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { month: item.month, day: item.day, name: item.name, scope: item.scope },
    });
    return { status: 201, data: toHolidayDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.holidayId));
    return { data: toHolidayDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.holidayId), body);
    await recordRequestAuditBestEffort(request, {
      action: "holiday.updated",
      resourceType: "holiday",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { month: item.month, day: item.day, name: item.name, scope: item.scope, isActive: item.isActive },
    });
    return { data: toHolidayDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}