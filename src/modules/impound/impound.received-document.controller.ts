import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { ReceivedDocumentService } from "./impound.received-document.service.js";
import { receivedDocumentResponseState, type ImpoundReceivedDocument } from "./impound.received-document.types.js";

export type ReceivedDocumentServiceResolver = () => Promise<ReceivedDocumentService>;

// §allowlist: tenant_id nunca sai; o arquivo do ofício é servido pelo módulo de anexos (sem caminho nem chave de
// armazenamento). Superfície do console autenticado (impound:read).
export function toReceivedDocumentDto(document: ImpoundReceivedDocument, today: string) {
  return {
    id: document.id,
    processId: document.processId,
    receivedOn: document.receivedOn,
    description: document.description,
    sender: document.sender ?? null,
    responseDueOn: document.responseDueOn ?? null,
    responseState: receivedDocumentResponseState(document, today),
    createdBy: document.createdBy ?? null,
    createdAt: document.createdAt.toISOString(),
    voided: Boolean(document.voidedAt),
    voidedAt: document.voidedAt ? document.voidedAt.toISOString() : null,
    voidedBy: document.voidedBy ?? null,
    voidReason: document.voidReason ?? null,
  };
}

export class ReceivedDocumentController {
  constructor(private readonly resolveService: ReceivedDocumentServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolve(request);
    const includeVoided = String(request.query?.includeVoided ?? request.query?.include_voided ?? "") === "true";
    const documents = await service.list(actor, readRouteParam(request.params.processId), includeVoided);
    const today = service.todayBusinessDate();
    return { body: { items: documents.map((document) => toReceivedDocumentDto(document, today)), today } };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolve(request);
    const document = await service.create(actor, readRouteParam(request.params.processId), (request.body ?? {}) as Record<string, unknown>);
    // §2.8: a descrição e o órgão são texto livre (podem citar pessoas) — nunca entram na auditoria.
    await recordRequestAuditBestEffort(request, {
      action: "impound.received_document.created",
      resourceType: "impound_received_document",
      resourceId: document.id,
      outcome: "success",
      severity: "info",
      metadata: { processId: document.processId, hasResponseDue: Boolean(document.responseDueOn) },
    });
    return { status: 201, data: toReceivedDocumentDto(document, service.todayBusinessDate()) };
  }

  async voidDocument(request: Request) {
    const [service, actor] = await this.resolve(request);
    const document = await service.voidDocument(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.documentId),
      (request.body ?? {}) as Record<string, unknown>,
    );
    // §2.8: o texto do motivo não entra na auditoria; a linha anulada guarda motivo, quem e quando.
    await recordRequestAuditBestEffort(request, {
      action: "impound.received_document.voided",
      resourceType: "impound_received_document",
      resourceId: document.id,
      outcome: "success",
      severity: "warning",
      metadata: { processId: document.processId },
    });
    return { data: toReceivedDocumentDto(document, service.todayBusinessDate()) };
  }

  private async resolve(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
