import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toTowDriverDto, toTowDriverListDto } from "./tow-driver.dto.js";
import type { TowDriverService } from "./tow-driver.service.js";

export type TowDriverServiceResolver = () => Promise<TowDriverService>;

export class TowDriverController {
  constructor(private readonly resolveService: TowDriverServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toTowDriverListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "tow_driver.created",
      resourceType: "tow_driver",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { fullName: item.fullName, supplierId: item.supplierId },
    });
    return { status: 201, data: toTowDriverDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.driverId));
    return { data: toTowDriverDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.driverId), body);
    const deactivating = body.is_active === false || body.isActive === false;
    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "tow_driver.deactivated" : "tow_driver.updated",
      resourceType: "tow_driver",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { fullName: item.fullName, supplierId: item.supplierId },
    });
    return { data: toTowDriverDto(item) };
  }

  async fromUser(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.linkUserToDriver(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "tow_driver.linked_from_user",
      resourceType: "tow_driver",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { userId: item.userId, supplierId: item.supplierId },
    });
    return { status: 201, data: toTowDriverDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
