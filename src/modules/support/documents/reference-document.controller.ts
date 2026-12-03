import type { Request } from "express";

import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../../core-saas/routes/http.js";
import { toReferenceDocumentDto, toReferenceDocumentListDto } from "./reference-document.dto.js";
import type { ReferenceDocumentService } from "./reference-document.service.js";

export type ReferenceDocumentServiceResolver = () => Promise<ReferenceDocumentService>;

export class ReferenceDocumentController {
  constructor(private readonly resolveService: ReferenceDocumentServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toReferenceDocumentListDto(result) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const document = await service.get(actor, readRouteParam(request.params.documentId));
    return { data: toReferenceDocumentDto(document) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}