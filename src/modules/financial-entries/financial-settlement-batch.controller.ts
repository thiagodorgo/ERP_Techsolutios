import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { parseSettlementBatchInput, type FinancialSettlementBatchService } from "./financial-settlement-batch.service.js";

export type FinancialSettlementBatchServiceResolver = () => Promise<FinancialSettlementBatchService>;

export class FinancialSettlementBatchController {
  constructor(private readonly resolveService: FinancialSettlementBatchServiceResolver) {}

  async preview(request: Request) {
    const context = requireTenantContext(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    parseSettlementBatchInput(body);
    const service = await this.resolveService();
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    return { data: await service.previewBatch(actor, body) };
  }

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    const { items, limit, offset, total } = await service.listBatches(actor, request.query as Record<string, unknown>);
    return { data: { items, pagination: { limit, offset, total } } };
  }

  async get(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    return { data: await service.getBatch(actor, readRouteParam(request.params.settlementBatchId)) };
  }
  async create(request: Request) {
    const context = requireTenantContext(request);
    parseSettlementBatchInput((request.body ?? {}) as Record<string, unknown>);
    const service = await this.resolveService();
    // As negações individuais vão junto: quem tem a chave geral mas "a pagar" negado não paga pelo lote.
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    const result = await service.settleBatch(actor, (request.body ?? {}) as Record<string, unknown>);
    if (result.replayed) return { status: 200, data: result };
    await recordRequestAuditBestEffort(request, {
      action: "financial_settlement_batch.created",
      resourceType: "financial_settlement_batch",
      resourceId: result.id,
      outcome: "success",
      severity: "info",
      metadata: {
        status: result.status,
        yard_id: result.yardId,
        titles: result.titleIds.length,
        entries: result.entryIds.length,
        cheques: result.chequeIds.length,
      },
    });
    return { status: 201, data: result };
  }
}

