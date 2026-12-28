// B-LEG-M14-03P — controller da promoção. O pedido de aprovação é ato do fluxo durável de aprovações
// (sob /approvals, como no bloco pai); a execução cria o processo novo sob o registro do arquivo.
import type { Request } from "express";
import { IncludeInYardIdentityConflictError } from "./legacy-archive-promotion.types.js";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toApprovalDto } from "../work-orders/approval.controller.js";
import { createDefaultLegacyArchivePromotionService, type LegacyArchivePromotionService, type LegacyPromotionExecution } from "./legacy-archive-promotion.service.js";
import {
  parseLegacyPromotionApprovalId,
  parseLegacyPromotionRecordId,
  parseLegacyPromotionRequest,
} from "./legacy-archive-promotion.validators.js";

export type LegacyArchivePromotionServiceResolver = () => Promise<LegacyArchivePromotionService>;

export class LegacyArchivePromotionController {
  constructor(private readonly resolveService: LegacyArchivePromotionServiceResolver = createDefaultLegacyArchivePromotionService) {}

  async requestApproval(request: Request) {
    const actor = requireTenantContext(request);
    const body = readBody(request);
    const recordId = parseLegacyPromotionRecordId(body.record_id);
    // F6 (B-GRV-CARGA-EXCLUIDOS) — as DUAS entradas existentes passam a aceitar o modo `include_in_yard`
    // no corpo (sem endpoint paralelo). O parser da inclusão precisa do fuso do pátio resolvido no
    // servidor, por isso o corpo segue cru para o serviço; o modo antigo continua validado aqui.
    if (isIncludeInYardBody(body)) {
      const service = await this.resolveService();
      const result = await service.requestInclusionApproval(actor, recordId, body);
      return { status: 201, data: { approval: toApprovalDto(result.approval), historical_record_id: recordId } };
    }
    const parsed = parseLegacyPromotionRequest(body);
    const service = await this.resolveService();
    const result = await service.requestPromotionApproval(actor, recordId, parsed);
    return { status: 201, data: { approval: toApprovalDto(result.approval), historical_record_id: recordId } };
  }

  async execute(request: Request) {
    const actor = requireTenantContext(request);
    const body = readBody(request);
    const recordId = readRouteParam(request.params.recordId);
    const approvalId = parseLegacyPromotionApprovalId(body.approval_id);
    if (isIncludeInYardBody(body)) {
      const service = await this.resolveService();
      try {
        return executionResult(recordId, await service.executeInclusion(actor, recordId, approvalId, body));
      } catch (error) {
        if (!(error instanceof IncludeInYardIdentityConflictError) || !error.processId || !error.details) throw error;
        return {
          status: error.statusCode,
          error: {
            code: error.code,
            reason: error.reason,
            message: error.message,
            existing_process: {
              process_id: error.processId,
              yard_name: error.details.yardName,
              status: error.details.status,
              entered_at: error.details.enteredAt?.toISOString() ?? null,
            },
          },
        };
      }
    }
    const parsed = parseLegacyPromotionRequest(body);
    const service = await this.resolveService();
    const result = await service.executePromotion(actor, recordId, approvalId, parsed);
    return executionResult(recordId, result);
  }
}

function isIncludeInYardBody(body: Record<string, unknown>): boolean {
  return body.mode === "include_in_yard";
}

function executionResult(recordId: string, result: LegacyPromotionExecution) {
  return {
    status: result.reused ? 200 : 201,
    data: {
      process_id: result.processId,
      historical_record_id: recordId,
      effective_from: result.effectiveFrom.toISOString(),
      reused: result.reused,
    },
  };
}

function readBody(request: Request): Record<string, unknown> {
  return request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
}
