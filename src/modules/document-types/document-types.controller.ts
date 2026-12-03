import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toDocumentTypeDto, toDocumentTypeListDto } from "./document-types.dto.js";
import type { DocumentTypeService } from "./document-types.service.js";

export type DocumentTypeServiceResolver = () => Promise<DocumentTypeService>;

export class DocumentTypeController {
  constructor(private readonly resolveService: DocumentTypeServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toDocumentTypeListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "document_type.created",
      resourceType: "document_type",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, shortName: item.shortName, paymentMethod: item.paymentMethod },
    });
    return { status: 201, data: toDocumentTypeDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.documentTypeId));
    return { data: toDocumentTypeDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.documentTypeId), body);
    await recordRequestAuditBestEffort(request, {
      action: "document_type.updated",
      resourceType: "document_type",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, shortName: item.shortName, paymentMethod: item.paymentMethod, isActive: item.isActive },
    });
    return { data: toDocumentTypeDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
