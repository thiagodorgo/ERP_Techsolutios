import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { readFleetConsumption } from "../fleet-finance/fleet-consumption-read.js";
import { toFuelLogDto, toFuelLogListDto } from "./fuel-log.dto.js";
import type { FuelLogService } from "./fuel-log.service.js";

export type FuelLogServiceResolver = () => Promise<FuelLogService>;

export class FuelLogController {
  constructor(private readonly resolveService: FuelLogServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);

    return {
      body: toFuelLogListDto(result),
    };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const { entry, replayed } = await service.createOrReplay(actor, request.body ?? {});
    // B-FROTA-INTERLIGADA F0a — repetição do mesmo pedido: devolve o já gravado, sem trilha nova (nada aconteceu agora).
    if (replayed) {
      return {
        status: 200,
        body: { data: toFuelLogDto(entry), replayed: true },
      };
    }

    await recordRequestAuditBestEffort(request, {
      action: "fuel_log.created",
      resourceType: "fuel_log",
      resourceId: entry.fuelLog.id,
      outcome: "success",
      severity: "info",
      metadata: {
        vehicleId: entry.fuelLog.vehicleId,
        fuelType: entry.fuelLog.fuelType,
        odometer: entry.fuelLog.odometer,
        // Ω4C PR-05 — não-PII: marcação do posto + id do fornecedor (nunca nome/tenant externo).
        stationType: entry.fuelLog.stationType,
        supplierId: entry.fuelLog.supplierId ?? null,
      },
    });

    return {
      status: 201,
      data: toFuelLogDto(entry),
    };
  }

  async summary(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.summary(actor, request.query as Record<string, unknown>) };
  }

  async fleetConsumption(request: Request) {
    const actor = requireTenantContext(request);
    const result = await readFleetConsumption(actor, request.query as Record<string, unknown>);
    return { data: result.portfolio };
  }

  async listPayableReview(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { body: await service.listPayableReview(actor, request.query as Record<string, unknown>) };
  }

  async confirmPayableReview(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.confirmPayableReview(actor, request.body ?? {}) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const entry = await service.get(actor, readRouteParam(request.params.fuelLogId));

    return {
      data: toFuelLogDto(entry),
    };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const entry = await service.update(actor, readRouteParam(request.params.fuelLogId), body);

    const deactivating = body.is_active === false || body.isActive === false;

    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "fuel_log.deactivated" : "fuel_log.updated",
      resourceType: "fuel_log",
      resourceId: entry.fuelLog.id,
      outcome: "success",
      severity: "info",
      metadata: deactivating
        ? {
            vehicleId: entry.fuelLog.vehicleId,
            isActive: entry.fuelLog.isActive,
          }
        : {
            vehicleId: entry.fuelLog.vehicleId,
            // Ω4C PR-05 — não-PII (marcação do posto + id do fornecedor).
            stationType: entry.fuelLog.stationType,
            supplierId: entry.fuelLog.supplierId ?? null,
          },
    });

    return {
      data: toFuelLogDto(entry),
    };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
