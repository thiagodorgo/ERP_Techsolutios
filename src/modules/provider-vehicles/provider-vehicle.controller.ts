import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { parseRenewAuthorization } from "./provider-vehicle.validators.js";
import { toProviderVehicleDto, toProviderVehicleListDto } from "./provider-vehicle.dto.js";
import type { ProviderVehicleService } from "./provider-vehicle.service.js";

/** A ação de auditoria de um PATCH: renovar a autorização, desativar ou atualizar. */
export function providerVehicleUpdateAuditAction(body: Record<string, unknown>): string {
  // Mesma leitura do serviço (a grafia em snake_case, quando presente, manda): audita o que de fato aconteceu.
  if (parseRenewAuthorization(body)) return "provider_vehicle.authorization_renewed";
  return body.is_active === false || body.isActive === false ? "provider_vehicle.deactivated" : "provider_vehicle.updated";
}

export type ProviderVehicleServiceResolver = () => Promise<ProviderVehicleService>;

export class ProviderVehicleController {
  constructor(private readonly resolveService: ProviderVehicleServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toProviderVehicleListDto(result, service.currentTime()) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "provider_vehicle.created",
      resourceType: "provider_vehicle",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { plate: item.plate, kind: item.kind },
    });
    return { status: 201, data: toProviderVehicleDto(item, service.currentTime()) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.vehicleId));
    return { data: toProviderVehicleDto(item, service.currentTime()) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.vehicleId), body);
    await recordRequestAuditBestEffort(request, {
      action: providerVehicleUpdateAuditAction(body),
      resourceType: "provider_vehicle",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { plate: item.plate, kind: item.kind },
    });
    return { data: toProviderVehicleDto(item, service.currentTime()) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
