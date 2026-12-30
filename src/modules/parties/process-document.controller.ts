import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toExitDocumentDto, toPrintListDto, toPrintRecordDto } from "./process-document.dto.js";
import type { ProcessDocumentService } from "./process-document.service.js";
import { parseDocumentType } from "./process-document.validators.js";

export type ProcessDocumentServiceResolver = () => Promise<ProcessDocumentService>;

// B-LEG-M08-06 — o controller só traduz HTTP ↔ serviço: quem decide permissão, estado, pessoa e
// máscara é o serviço (o backend é a autoridade; a tela apenas molda/esconde).
export class ProcessDocumentController {
  constructor(private readonly resolve: ProcessDocumentServiceResolver) {}

  private actor(req: Request) {
    return requireTenantContext(req);
  }

  async issue(req: Request) {
    const service = await this.resolve();
    const payload = await service.issue(
      this.actor(req),
      readRouteParam(req.params.processId),
      parseDocumentType(readRouteParam(req.params.documentType)),
      (req.query ?? {}) as Record<string, unknown>,
    );
    return { data: toExitDocumentDto(payload) };
  }

  async registerPrint(req: Request) {
    const service = await this.resolve();
    const { record, snapshot } = await service.registerPrint(
      this.actor(req),
      readRouteParam(req.params.processId),
      parseDocumentType(readRouteParam(req.params.documentType)),
      (req.body ?? {}) as Record<string, unknown>,
    );
    return { status: 201, data: toPrintRecordDto(record), snapshot: toExitDocumentDto(snapshot) };
  }

  async listPrints(req: Request) {
    const service = await this.resolve();
    const { result, limit } = await service.listPrints(
      this.actor(req),
      readRouteParam(req.params.processId),
      (req.query ?? {}) as Record<string, unknown>,
    );
    return toPrintListDto(result, limit);
  }
}
