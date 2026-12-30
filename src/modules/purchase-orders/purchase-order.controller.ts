import type { Request } from "express";
import { extractAuditRequestContext, recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { ApprovalAuditContext } from "../work-orders/approval.types.js";
import { resolveCostsVisibleForActor } from "../inventory/inventory.service.js";
import { toPurchaseOrderDto, toPurchaseOrderListDto } from "./purchase-order.dto.js";
import { toPurchaseOrderReceiptDto } from "./purchase-order.dto.js";
import type { PurchaseOrderService } from "./purchase-order.service.js";
import type { PurchaseOrder } from "./purchase-order.types.js";
type RawRecord = Record<string, unknown>;
export type PurchaseOrderServiceResolver = () => Promise<PurchaseOrderService>;
export class PurchaseOrderController {
  constructor(private readonly resolveService: PurchaseOrderServiceResolver) {}
  async list(request: Request) { const [service, actor, costsVisible] = await this.withActor(request); return { body: toPurchaseOrderListDto(await service.list(actor, request.query as RawRecord), costsVisible) }; }
  async create(request: Request) { const [service, actor, costsVisible] = await this.withActor(request); const order = await service.create(actor, (request.body ?? {}) as RawRecord); await audit(request, "purchase_order.created", order); return { status: 201, data: toPurchaseOrderDto(order, costsVisible) }; }
  async get(request: Request) {
    const [service, actor, costsVisible] = await this.withActor(request);
    const order = await service.get(actor, readRouteParam(request.params.purchaseOrderId));
    return { data: toPurchaseOrderDto(order, costsVisible, await service.mayDecide(actor, order)) };
  }
  async update(request: Request) { const [service, actor, costsVisible] = await this.withActor(request); const order = await service.update(actor, readRouteParam(request.params.purchaseOrderId), (request.body ?? {}) as RawRecord); await audit(request, `purchase_order.${order.status}`, order); return { data: toPurchaseOrderDto(order, costsVisible) }; }
  async approve(request: Request) { const [service, actor, costsVisible] = await this.withActor(request); const order = await service.approve(actor, readRouteParam(request.params.purchaseOrderId), (request.body ?? {}) as RawRecord, auditContextOf(request)); await audit(request, "purchase_order.approved", order); return { data: toPurchaseOrderDto(order, costsVisible) }; }
  async reject(request: Request) { const [service, actor, costsVisible] = await this.withActor(request); const order = await service.reject(actor, readRouteParam(request.params.purchaseOrderId), (request.body ?? {}) as RawRecord, auditContextOf(request)); await audit(request, "purchase_order.rejected", order); return { data: toPurchaseOrderDto(order, costsVisible) }; }
  async receive(request: Request) { const [service, actor, costsVisible] = await this.withActor(request); const receipt = await service.receive(actor, readRouteParam(request.params.purchaseOrderId), (request.body ?? {}) as RawRecord); return { status: 201, data: toPurchaseOrderReceiptDto(receipt, costsVisible) }; }
  private async withActor(request: Request) { const actor = requireTenantContext(request); return [await this.resolveService(), actor, await resolveCostsVisibleForActor(actor)] as const; }
}
async function audit(request: Request, action: string, order: PurchaseOrder) { await recordRequestAuditBestEffort(request, { action, resourceType: "purchase_order", resourceId: order.id, outcome: "success", severity: "info", metadata: { status: order.status, approvalId: order.approval_id } }); }
function auditContextOf(request: Request): ApprovalAuditContext { const c = extractAuditRequestContext(request); return { actorEmail: c.actorEmail, requestId: c.requestId, correlationId: c.correlationId, ipAddress: c.ipAddress, userAgent: c.userAgent }; }
