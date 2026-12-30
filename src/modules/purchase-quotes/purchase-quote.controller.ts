import type { Request } from "express";

import { extractAuditRequestContext, recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { ApprovalAuditContext } from "../work-orders/approval.types.js";
import { resolveCostsVisibleForActor } from "../inventory/inventory.service.js";
import { toPurchaseQuoteDetailDto, toPurchaseQuoteDto, toPurchaseQuoteListDto } from "./purchase-quote.dto.js";
import type { PurchaseQuoteService } from "./purchase-quote.service.js";
import type { PurchaseQuote } from "./purchase-quote.types.js";

export type PurchaseQuoteServiceResolver = () => Promise<PurchaseQuoteService>;

type RawRecord = Record<string, unknown>;

export class PurchaseQuoteController {
  constructor(private readonly resolveService: PurchaseQuoteServiceResolver) {}

  async list(request: Request) {
    const [service, actor, costsVisible] = await this.resolveServiceWithActor(request);
    return { body: toPurchaseQuoteListDto(await service.list(actor, request.query as RawRecord), costsVisible) };
  }

  async create(request: Request) {
    const [service, actor, costsVisible] = await this.resolveServiceWithActor(request);
    const quote = await service.create(actor, (request.body ?? {}) as RawRecord);
    await audit(request, "purchase_quote.created", quote);
    return { status: 201, data: toPurchaseQuoteDto(quote, costsVisible) };
  }

  async get(request: Request) {
    const [service, actor, costsVisible] = await this.resolveServiceWithActor(request);
    const quote = await service.get(actor, readRouteParam(request.params.quoteId));
    const canDecide = await service.mayDecide(actor, quote);
    return { data: toPurchaseQuoteDetailDto({ ...quote, canDecide }, costsVisible) };
  }

  async update(request: Request) {
    const [service, actor, costsVisible] = await this.resolveServiceWithActor(request);
    const quote = await service.update(actor, readRouteParam(request.params.quoteId), (request.body ?? {}) as RawRecord);
    await audit(request, quote.status === "draft" ? "purchase_quote.updated" : `purchase_quote.${quote.status}`, quote);
    return { data: toPurchaseQuoteDto(quote, costsVisible) };
  }

  // A decisão grava a trilha da esteira de aprovações (approval.*); aqui só a do módulo, sem valor nem tenant.
  async approve(request: Request) {
    const [service, actor, costsVisible] = await this.resolveServiceWithActor(request);
    const quote = await service.approve(actor, readRouteParam(request.params.quoteId), (request.body ?? {}) as RawRecord, auditContextOf(request));
    await audit(request, "purchase_quote.approved", quote);
    return { data: toPurchaseQuoteDto(quote, costsVisible) };
  }

  async reject(request: Request) {
    const [service, actor, costsVisible] = await this.resolveServiceWithActor(request);
    const quote = await service.reject(actor, readRouteParam(request.params.quoteId), (request.body ?? {}) as RawRecord, auditContextOf(request));
    await audit(request, "purchase_quote.rejected", quote);
    return { data: toPurchaseQuoteDto(quote, costsVisible) };
  }

  async share(request: Request) {
    const actor = requireTenantContext(request);
    const quoteId = readRouteParam(request.params.quoteId);
    const data = await (await this.resolveService()).share(actor, quoteId);
    await auditShare(request, "purchase_quote.share_issued", quoteId);
    return { status: 201, data };
  }

  async revokeShare(request: Request) {
    const actor = requireTenantContext(request);
    const quoteId = readRouteParam(request.params.quoteId);
    await (await this.resolveService()).revokeShare(actor, quoteId);
    await auditShare(request, "purchase_quote.share_revoked", quoteId);
    return { data: { revoked: true } };
  }

  private async resolveServiceWithActor(request: Request) {
    const actor = requireTenantContext(request);
    return [await this.resolveService(), actor, await resolveCostsVisibleForActor(actor)] as const;
  }
}

// Auditoria best-effort: só estado e identificadores internos da cotação (§2.8: nada de token, caminho ou tenant).
async function audit(request: Request, action: string, quote: PurchaseQuote): Promise<void> {
  await recordRequestAuditBestEffort(request, {
    action,
    resourceType: "purchase_quote",
    resourceId: quote.id,
    outcome: "success",
    severity: "info",
    metadata: { status: quote.status, approvalId: quote.approval_id },
  });
}

async function auditShare(request: Request, action: string, quoteId: string): Promise<void> {
  await recordRequestAuditBestEffort(request, {
    action,
    resourceType: "purchase_quote",
    resourceId: quoteId.trim().toLowerCase(),
    outcome: "success",
    severity: "info",
  });
}

function auditContextOf(request: Request): ApprovalAuditContext {
  const context = extractAuditRequestContext(request);
  return {
    actorEmail: context.actorEmail,
    requestId: context.requestId,
    correlationId: context.correlationId,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  };
}
