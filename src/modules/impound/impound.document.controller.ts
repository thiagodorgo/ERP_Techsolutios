import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toImpoundDocumentDto, toImpoundDocumentListDto, toImpoundDocumentVersionHistoryDto, toImpoundDocumentVersionsDto, toIssuedDocumentPrintDto } from "./impound.document.dto.js";
import type { DocumentMoneyVisibility } from "./impound.document.dto.js";
import { canReadAuctionCommitmentTerm } from "./impound.document.service.js";
import type { ImpoundDocumentService } from "./impound.document.service.js";
import { ImpoundDocumentError, isImpoundDocumentType } from "./impound.document.types.js";
import type { DocumentSourceSelectors } from "./impound.document.types.js";

export type ImpoundDocumentServiceResolver = () => Promise<ImpoundDocumentService>;

export class ImpoundDocumentController {
  constructor(private readonly resolveService: ImpoundDocumentServiceResolver) {}

  async listDocuments(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const documents = await service.listDocuments(actor, readRouteParam(request.params.processId));
    return { body: toImpoundDocumentListDto(documents, this.moneyVisibility(actor)) };
  }

  async getDocument(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const document = await service.getDocument(actor, readRouteParam(request.params.processId), readRouteParam(request.params.documentId));
    return { data: toImpoundDocumentDto(document, this.moneyVisibility(actor)) };
  }

  async getDocumentVersion(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    if (request.query.imagem_entrada !== undefined) {
      const file = await service.getEntryDocumentImage(
        actor,
        readRouteParam(request.params.processId),
        readRouteParam(request.params.documentId),
        readRouteParam(request.params.version),
        request.query.imagem_entrada,
      );
      return { file, headers: { "Cache-Control": "no-store" } };
    }
    const document = await service.getDocumentVersion(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.documentId),
      readRouteParam(request.params.version),
    );
    return { data: toImpoundDocumentDto(document, this.moneyVisibility(actor)) };
  }

  async listDocumentVersions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const documentId = readRouteParam(request.params.documentId);
    const { limit, before_version: beforeVersion } = request.query;
    if (limit !== undefined || beforeVersion !== undefined) {
      const page = await service.listDocumentVersionHistory(actor, processId, documentId, { limit, beforeVersion });
      return { body: toImpoundDocumentVersionHistoryDto(page.latest, page.versions, page.nextBeforeVersion) };
    }
    const versions = await service.listDocumentVersions(actor, processId, documentId);
    return { body: toImpoundDocumentVersionsDto(versions[0] ?? null, versions, this.moneyVisibility(actor)) };
  }

  async createDocument(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const document = await service.createDocument(actor, readRouteParam(request.params.processId), body);
    await recordRequestAuditBestEffort(request, {
      action: "impound.document.created",
      resourceType: "impound_process_document",
      resourceId: document.id,
      outcome: "success",
      severity: "info",
      metadata: { processId: document.processId, documentType: document.documentType, version: document.version },
    });
    return { status: 201, data: toImpoundDocumentDto(document, this.moneyVisibility(actor)) };
  }

  async createDocumentVersion(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const document = await service.createDocumentVersion(actor, readRouteParam(request.params.processId), readRouteParam(request.params.documentId), body);
    await recordRequestAuditBestEffort(request, {
      action: "impound.document.version_created",
      resourceType: "impound_process_document",
      resourceId: document.id,
      outcome: "success",
      severity: "info",
      metadata: { processId: document.processId, documentId: document.documentId, version: document.version },
    });
    return { status: 201, data: toImpoundDocumentDto(document, this.moneyVisibility(actor)) };
  }

  async issueAndPrintDocument(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const documentType = readRouteParam(request.params.documentType);
    if (!isImpoundDocumentType(documentType)) {
      throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "invalid_document_type", "documentType is not allowed.");
    }

    // O corpo só fornece seletores; o conteúdo imprimível é derivado no servidor.
    const body = (request.body ?? {}) as Record<string, unknown>;
    const selectors: DocumentSourceSelectors = {
      ...(typeof body.documentId === "string" && body.documentId.length > 0 ? { documentId: body.documentId } : {}),
      ...(body.version !== undefined ? { version: body.version } : {}),
      // A forma do valor é conferida no serviço (400); para os outros tipos o campo é ignorado.
      ...(documentType === "REPAIR_PRESENTATION_TERM" && body.presentation_id !== undefined
        ? { presentationId: body.presentation_id as string }
        : {}),
      ...(documentType === "TRANSPORT_AUTHORIZATION" && body.partyId !== undefined ? { partyId: body.partyId } : {}),
    };

    const result = await service.issueAndRegisterDocumentPrint(actor, readRouteParam(request.params.processId), documentType, selectors);
    await recordRequestAuditBestEffort(request, {
      action: "impound.document.printed",
      resourceType: "impound_process_document",
      resourceId: result.document.id,
      outcome: "success",
      severity: "info",
      metadata: { processId: result.document.processId, documentType: result.document.documentType, version: result.document.version },
    });
    return { status: 201, data: toIssuedDocumentPrintDto(result, this.moneyVisibility(actor)) };
  }

  async issueQrCode(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const code = await service.issueQrCode(actor, readRouteParam(request.params.processId));
    return { data: { code } };
  }

  async resolveQrCode(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = await service.resolveQrCode(actor, readRouteParam(request.params.code));
    return { data: { processId } };
  }

  private moneyVisibility({ permissions, roles }: { permissions: readonly string[]; roles: readonly string[] }): DocumentMoneyVisibility {
    return {
      chargingRead: permissions.includes("charging:read"),
      nonDebtMoneyRead: canReadNonDebtMoney(permissions),
      // B-LEG-M06-06 — o mesmo predicado do serviço decide os metadados seguros na coleção mista.
      commitmentTermRead: canReadAuctionCommitmentTerm({ permissions, roles }),
    };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
