import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toVehicleTypeDto, toVehicleTypeListDto } from "./vehicle-types.dto.js";
import type { VehicleTypeService } from "./vehicle-types.service.js";

export type VehicleTypeServiceResolver = () => Promise<VehicleTypeService>;

export class VehicleTypeController {
  constructor(private readonly resolveService: VehicleTypeServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toVehicleTypeListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "vehicle_type.created",
      resourceType: "vehicle_type",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, category: item.category },
    });
    return { status: 201, data: toVehicleTypeDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.vehicleTypeId));
    return { data: toVehicleTypeDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.vehicleTypeId), body);
    await recordRequestAuditBestEffort(request, {
      action: "vehicle_type.updated",
      resourceType: "vehicle_type",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, category: item.category, isActive: item.isActive },
    });
    return { data: toVehicleTypeDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}