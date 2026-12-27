import type { Request } from "express";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { FiscalManualDocumentService } from "./fiscal-manual-document.service.js";
import type { FiscalManualDocument } from "./fiscal-manual-document.types.js";

export type FiscalManualDocumentServiceResolver = () => Promise<FiscalManualDocumentService>;

function toManualDocumentDto(document: FiscalManualDocument) {
  return {
    id: document.id,
    processId: document.processId,
    documentType: document.documentType,
    documentNumber: document.documentNumber,
    issueDate: document.issueDate,
    documentUrl: document.documentUrl,
    origin: document.origin,
    status: document.status,
    voidedAt: document.voidedAt?.toISOString() ?? null,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

export class FiscalManualDocumentController {
  constructor(private readonly resolveService: FiscalManualDocumentServiceResolver) {}

  async register(request: Request) {
    const [service, actor, processId] = await this.context(request);
    const { document, replayed } = await service.register(actor, processId, request.body);
    return { status: 201, data: { ...toManualDocumentDto(document), replayed } };
  }

  async list(request: Request) {
    const [service, actor, processId] = await this.context(request);
    const documents = await service.listForProcess(actor, processId);
    return { data: documents.map(toManualDocumentDto) };
  }

  async void(request: Request) {
    const [service, actor, processId] = await this.context(request);
    const { document, replayed } = await service.void(actor, processId, readRouteParam(request.params.documentId), request.body);
    return { data: { ...toManualDocumentDto(document), replayed } };
  }

  private async context(request: Request) {
    return [await this.resolveService(), {
      ...requireTenantContext(request),
      email: request.actor?.email,
      authType: request.actor?.authType,
    }, readRouteParam(request.params.processId)] as const;
  }
}
