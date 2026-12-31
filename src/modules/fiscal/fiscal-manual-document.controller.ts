import type { Request } from "express";
import type { AttachmentServiceResolver } from "../attachments/attachment.controller.js";
import { toAttachmentDto } from "../attachments/attachment.dto.js";
import { createDefaultAttachmentService } from "../attachments/attachment.service.js";
import { isMultipartAttachmentRequest, parseMultipartAttachmentRequest } from "../attachments/attachment.storage.js";
import { AttachmentError, FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE, type Attachment } from "../attachments/attachment.types.js";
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

function toManualFileDto(attachment: Attachment) {
  const { id, fileName, extension, contentType, sizeBytes, status, uploadedAt } = toAttachmentDto(attachment);
  return { id, fileName, extension, contentType, sizeBytes, status, uploadedAt };
}

export class FiscalManualDocumentController {
  constructor(
    private readonly resolveService: FiscalManualDocumentServiceResolver,
    private readonly resolveAttachments: AttachmentServiceResolver = createDefaultAttachmentService,
  ) {}

  async register(request: Request) {
    const [service, actor, processId] = await this.context(request);
    const { document, replayed } = await service.register(actor, processId, request.body);
    return { status: 201, data: { ...toManualDocumentDto(document), replayed } };
  }

  async list(request: Request) {
    const [service, actor, processId] = await this.context(request);
    const documents = await service.listForProcess(actor, processId);
    return {
      data: documents.map((document) => ({
        ...toManualDocumentDto(document),
        justification: document.justification,
        notes: document.notes?.replace(/\d{44,}/g, "[chave fiscal ocultada]") ?? null,
        voidReason: document.voidReason,
      })),
    };
  }

  async void(request: Request) {
    const [service, actor, processId] = await this.context(request);
    const { document, replayed } = await service.void(actor, processId, readRouteParam(request.params.documentId), request.body);
    return { data: { ...toManualDocumentDto(document), replayed } };
  }

  async uploadFile(request: Request) {
    const { service, actor, target } = await this.fileContext(request);
    if (!isMultipartAttachmentRequest(request)) {
      throw new AttachmentError(400, "ATTACHMENT_INVALID", "multipart_required", "Envie um arquivo no campo file.");
    }
    const upload = await parseMultipartAttachmentRequest(request);
    const attachment = await service.createUploadedAttachment(actor, target.entityType, target.entityId, upload);
    return { status: 201, data: toManualFileDto(attachment) };
  }

  async listFiles(request: Request) {
    const { service, actor, target } = await this.fileContext(request);
    const files = await service.listAttachments(actor, target.entityType, target.entityId);
    return { data: files.map(toManualFileDto) };
  }

  async downloadFile(request: Request) {
    const { service, actor, target } = await this.fileContext(request);
    return service.getAttachmentDownload(actor, readRouteParam(request.params.attachmentId), target);
  }

  private async fileContext(request: Request) {
    const [fiscal, actor, processId] = await this.context(request);
    const documentId = readRouteParam(request.params.documentId);
    await fiscal.attachmentTarget(actor, documentId, processId);
    return {
      service: await this.resolveAttachments(), actor,
      target: { entityType: FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE, entityId: documentId },
    };
  }

  private async context(request: Request) {
    return [await this.resolveService(), {
      ...requireTenantContext(request),
      email: request.actor?.email,
      authType: request.actor?.authType,
    }, readRouteParam(request.params.processId)] as const;
  }
}
