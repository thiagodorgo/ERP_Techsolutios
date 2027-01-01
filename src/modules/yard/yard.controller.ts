import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toYardAreaDto,
  toYardAreaListDto,
  toYardDto,
  toYardChoiceListDto, toYardListDto,
  toYardOccupancyDto,
  toYardSpotDto,
  toYardSpotListDto,
} from "./yard.dto.js";
import type { YardService } from "./yard.service.js";
import { YardError, type Yard } from "./yard.types.js";

export type YardServiceResolver = () => Promise<YardService>;

export class YardController {
  constructor(private readonly resolveService: YardServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: actor.permissions.includes("yard:read") ? toYardListDto(result) : toYardChoiceListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const written = await writeOrSharedAccountNotice(() => service.create(actor, request.body ?? {}));
    if (written.notice) return written.notice;
    const { yard } = written;
    await recordRequestAuditBestEffort(request, {
      action: "yard.created",
      resourceType: "yard",
      resourceId: yard.id,
      outcome: "success",
      severity: "info",
      metadata: { active: yard.active },
    });
    return { status: 201, data: toYardDto(yard, { includeSensitive: canManageYard(actor.permissions) }) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const yard = await service.getForRead(actor, readRouteParam(request.params.yardId));
    return { data: toYardDto(yard, { includeSensitive: canManageYard(actor.permissions) }) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const written = await writeOrSharedAccountNotice(() => service.update(actor, readRouteParam(request.params.yardId), body));
    if (written.notice) return written.notice;
    const { yard } = written;
    const deactivating = body.active === false;
    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "yard.deactivated" : "yard.updated",
      resourceType: "yard",
      resourceId: yard.id,
      outcome: "success",
      severity: "info",
      metadata: { active: yard.active },
    });
    return { data: toYardDto(yard, { includeSensitive: canManageYard(actor.permissions) }) };
  }

  async occupancy(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const yardId = readRouteParam(request.params.yardId);
    const spots = await service.getOccupancy(actor, yardId);
    return { body: toYardOccupancyDto(yardId, spots) };
  }

  async listAreas(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const areas = await service.listAreas(actor, readRouteParam(request.params.yardId));
    return { body: toYardAreaListDto(areas) };
  }

  async createArea(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const area = await service.createArea(actor, readRouteParam(request.params.yardId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "yard_area.created",
      resourceType: "yard_area",
      resourceId: area.id,
      outcome: "success",
      severity: "info",
      metadata: { yardId: area.yardId, kind: area.kind },
    });
    return { status: 201, data: toYardAreaDto(area) };
  }

  async getArea(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const area = await service.getArea(actor, readRouteParam(request.params.areaId));
    return { data: toYardAreaDto(area) };
  }

  async updateArea(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const area = await service.updateArea(actor, readRouteParam(request.params.areaId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "yard_area.updated",
      resourceType: "yard_area",
      resourceId: area.id,
      outcome: "success",
      severity: "info",
      metadata: { yardId: area.yardId, kind: area.kind },
    });
    return { data: toYardAreaDto(area) };
  }

  async listSpots(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const spots = await service.listSpots(actor, readRouteParam(request.params.areaId));
    return { body: toYardSpotListDto(spots) };
  }

  async createSpot(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const spot = await service.createSpot(actor, readRouteParam(request.params.areaId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "yard_spot.created",
      resourceType: "yard_spot",
      resourceId: spot.id,
      outcome: "success",
      severity: "info",
      metadata: { areaId: spot.areaId, status: spot.status },
    });
    return { status: 201, data: toYardSpotDto(spot) };
  }

  async getSpot(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const spot = await service.getSpot(actor, readRouteParam(request.params.spotId));
    return { data: toYardSpotDto(spot) };
  }

  async updateSpot(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const spot = await service.updateSpot(actor, readRouteParam(request.params.spotId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "yard_spot.updated",
      resourceType: "yard_spot",
      resourceId: spot.id,
      outcome: "success",
      severity: "info",
      metadata: { areaId: spot.areaId, status: spot.status },
    });
    return { data: toYardSpotDto(spot) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}

type SharedAccountNotice = { readonly status: number; readonly body: unknown };

// B-GRV-PATIO-CONTA-ALHEIA — o tratador comum de erros não leva detalhe nenhum. Só o aviso da conta dividida sai daqui com
// os nomes dos pátios, que o repositório já recortou pelo alcance da pessoa; toda outra recusa segue o caminho comum.
async function writeOrSharedAccountNotice(
  write: () => Promise<Yard>,
): Promise<{ readonly yard: Yard; readonly notice?: undefined } | { readonly notice: SharedAccountNotice }> {
  try {
    return { yard: await write() };
  } catch (error) {
    if (!(error instanceof YardError) || !error.details) throw error;
    const { code, reason, message, details } = error;
    return { notice: { status: error.statusCode, body: { error: { code, reason, message, details } } } };
  }
}

// B-LEG-M01-10 (A5) — "gerenciar pátios" = permissão de escrita que JÁ existe (yard:create/update).
// yard:manage não existe (deferido ao PR-06) e não foi criado aqui.
function canManageYard(permissions: readonly string[]): boolean {
  return permissions.includes("yard:update") || permissions.includes("yard:create");
}
