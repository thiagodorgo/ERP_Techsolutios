import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toServiceCatalogDto, toServiceCatalogListDto, toWorkOrderServiceOptionsDto } from "./service-catalog.dto.js";
import type { ServiceCatalogService } from "./service-catalog.service.js";
import { ServiceCatalogError, type ServiceCatalog } from "./service-catalog.types.js";

export type ServiceCatalogServiceResolver = () => Promise<ServiceCatalogService>;

export class ServiceCatalogController {
  constructor(private readonly resolveService: ServiceCatalogServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);

    return {
      body: toServiceCatalogListDto(result),
    };
  }

  async listWorkOrderOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, {
      search: request.query.search,
      limit: request.query.limit || "100",
      offset: request.query.offset,
      is_active: "true",
    });

    return {
      body: toWorkOrderServiceOptionsDto(result),
    };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    let item: ServiceCatalog;
    try {
      item = await service.create(actor, request.body ?? {});
    } catch (error) {
      if (error instanceof ServiceCatalogError && error.details !== undefined) {
        return this.errorResultWithDetails(error);
      }
      throw error;
    }

    await recordRequestAuditBestEffort(request, {
      action: "service_catalog.created",
      resourceType: "service_catalog",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: {
        name: item.name,
        custodyProfileId: item.custodyProfileId ?? null,
      },
    });

    return {
      status: 201,
      data: toServiceCatalogDto(item),
    };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.serviceId));

    return {
      data: toServiceCatalogDto(item),
    };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const serviceId = readRouteParam(request.params.serviceId);
    // Audit "antes e depois" da ligação de custódia (D-DONO-2312-CHAMADO-SERVICO-RECIBO): a leitura do
    // "antes" é feita aqui para não mudar a assinatura do serviço; o "depois" sai do próprio retorno.
    const before = await service.get(actor, serviceId);
    let item: ServiceCatalog;
    try {
      item = await service.update(actor, serviceId, body);
    } catch (error) {
      if (error instanceof ServiceCatalogError && error.details !== undefined) {
        return this.errorResultWithDetails(error);
      }
      throw error;
    }

    const deactivating = body.is_active === false || body.isActive === false;

    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "service_catalog.deactivated" : "service_catalog.updated",
      resourceType: "service_catalog",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: {
        name: item.name,
        ...(deactivating ? { isActive: item.isActive } : {}),
        custodyProfileBefore: before.custodyProfileId ?? null,
        custodyProfileAfter: item.custodyProfileId ?? null,
      },
    });

    return {
      data: toServiceCatalogDto(item),
    };
  }

  private errorResultWithDetails(error: ServiceCatalogError) {
    return {
      status: error.statusCode,
      body: {
        error: {
          code: error.code,
          reason: error.reason,
          message: error.message,
          details: error.details,
        },
      },
    };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
