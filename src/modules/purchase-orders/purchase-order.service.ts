import { env } from "../../config/env.js";
import { canAccessScopedResource, resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { resolveCostsVisibleForActor } from "../inventory/inventory.service.js";
import type { ApprovalService } from "../work-orders/approval.service.js";
import { ApprovalError, type ApprovalActorContext, type ApprovalAuditContext } from "../work-orders/approval.types.js";
import { keepHiddenUnitValues, type HiddenValueRefusals } from "./purchase-hidden-value.js";
import { InMemoryPurchaseOrderRepository, type PurchaseOrderRepository, type PurchaseOrderStore } from "./purchase-order.repository.js";
import { PURCHASE_ORDER_PERMISSIONS, PurchaseOrderError, purchaseOrderNotFound, purchaseOrderReferenceNotFound, type ListPurchaseOrdersResult, type PurchaseOrder, type PurchaseOrderActorContext, type PurchaseOrderReceipt, type PurchaseOrderStatus, type UpdatePurchaseOrderDraftInput } from "./purchase-order.types.js";
import { hasField, parseItems, parseItemsWithHiddenValue, parseLimit, parseOffset, parseOptionalNotes, parseOptionalStatus, parseOptionalUuid, parseReceivePurchaseOrderInput, parseRequiredUuid, parseTitle, readField } from "./purchase-order.validators.js";

type RawRecord = Record<string, unknown>;
export type PurchaseOrderSupplierResolver = (actor: PurchaseOrderActorContext, supplierId: string) => Promise<{ readonly id: string; readonly name: string } | null>;
export type PurchaseOrderDependencies = { readonly resolveSupplier: PurchaseOrderSupplierResolver; readonly accessScopes: UserAccessScopeReader; readonly resolveApprovals: () => Promise<ApprovalService>;
  /** Quem vê o valor da compra; o padrão é a mesma função da resposta (`costsVisible`). */
  readonly resolveCostsVisible?: (actor: PurchaseOrderActorContext) => Promise<boolean>;
  /** A viatura está no alcance do ator? O padrão é o recorte por pátio de base do cadastro. */
  readonly resolveVehicle?: (actor: PurchaseOrderActorContext, vehicleId: string) => Promise<boolean>;
};
const PENDING_REASON = "Pedido de compra enviado para aprovação.";

export class PurchaseOrderService {
  constructor(private readonly repository: PurchaseOrderRepository, private readonly deps: PurchaseOrderDependencies) {}
  async list(actor: PurchaseOrderActorContext, query: RawRecord): Promise<ListPurchaseOrdersResult> {
    const scope = await this.scopeOf(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const result = await store.list({ tenantId: actor.tenantId, yardIds: scope.organizationWide ? undefined : [...scope.yardIds], status: parseOptionalStatus(query.status), supplierId: parseOptionalUuid(readField(query, "supplier_id", "supplierId"), "supplier_id") ?? undefined, limit: parseLimit(query.limit), offset: parseOffset(query.offset) });
      const items: PurchaseOrder[] = [];
      for (const order of result.items) items.push(await syncDecision(store, order));
      if (!mayReadReceiptBalance(actor)) return { ...result, items };
      const balances = await store.readReceiptBalances(actor.tenantId, items.filter((order) => order.status === "received"));
      return { ...result, items: items.map((order) => order.status === "received" ? withReceiptBalances(order, balances) : order) };
    });
  }
  async create(actor: PurchaseOrderActorContext, body: RawRecord): Promise<PurchaseOrder> {
    const supplierId = parseRequiredUuid(readField(body, "supplier_id", "supplierId"), "supplier_id");
    const vehicleId = parseOptionalUuid(readField(body, "vehicle_id", "vehicleId"), "vehicle_id") ?? null;
    const yardId = parseOptionalUuid(readField(body, "yard_id", "yardId"), "yard_id") ?? null;
    assertCreationRequirements("purchaseOrder", { yard_id: yardId });
    const scope = await this.scopeOf(actor); if (!canAccessScopedResource(scope, { yardId })) throw purchaseOrderReferenceNotFound("yard_id");
    const supplier = await this.deps.resolveSupplier(actor, supplierId); if (!supplier) throw purchaseOrderReferenceNotFound("supplier_id");
    if (vehicleId) await this.assertVehicleReach(actor, vehicleId);
    return withReferenceErrors(() => this.repository.withTenant(actor.tenantId, (store) => store.create({ tenantId: actor.tenantId, supplierId: supplier.id, supplierName: supplier.name, vehicleId, yardId, title: parseTitle(body.title), notes: parseOptionalNotes(body.notes) ?? null, requestedBy: actor.userId, items: parseItems(body.items) })));
  }
  async get(actor: PurchaseOrderActorContext, orderId: string): Promise<PurchaseOrder> {
    const id = parseRequiredUuid(orderId, "purchaseOrderId"); const scope = await this.scopeOf(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const order = await syncDecision(store, await findScoped(store, actor, scope, id));
      const details = await store.readDetails?.(order);
      const fullOrder = { ...order, ...details };
      if (!mayReadReceiptBalance(actor) || !["approved", "ordered", "received"].includes(order.status)) return fullOrder;
      return withReceiptBalances(fullOrder, await store.readReceiptBalances(actor.tenantId, [order]));
    });
  }
  async mayDecide(actor: PurchaseOrderActorContext, order: PurchaseOrder): Promise<boolean | undefined> {
    if (!actor.permissions.includes("purchase_orders:approve")) return undefined;
    if (order.status !== "submitted" || !order.approval_id || actor.userId === order.requested_by) return false;
    if (!actor.roles.includes("finance") && !actor.roles.includes("tenant_admin")) return false;
    try {
      const approval = await (await this.deps.resolveApprovals()).get(actor, order.approval_id);
      return approval.status === "pending_approval" && actor.userId !== approval.requestedByUserId;
    } catch (error) {
      if (error instanceof ApprovalError && error.statusCode === 404) return false;
      throw error;
    }
  }

  async update(actor: PurchaseOrderActorContext, orderId: string, body: RawRecord): Promise<PurchaseOrder> {
    const id = parseRequiredUuid(orderId, "purchaseOrderId");
    if (hasField(body, "status", "status")) {
      if (Object.keys(body).some((key) => key !== "status")) throw new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "status_change_alone", "Mude o estado sem outros campos.");
      if (body.status === "submitted") return this.submit(actor, id);
      if (body.status === "ordered") return this.transition(actor, id, ["approved"], "ordered");
      if (body.status === "canceled") return this.transition(actor, id, ["draft", "approved", "ordered", "rejected"], "canceled");
      throw new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "invalid_status_change", "Mudança de estado inválida.");
    }
    return this.updateDraft(actor, id, body);
  }
  async approve(actor: PurchaseOrderActorContext, orderId: string, body: RawRecord, context?: ApprovalAuditContext) { return this.decide(actor, orderId, (service, approvalId) => service.approve(actor as ApprovalActorContext, approvalId, body, context)); }
  async reject(actor: PurchaseOrderActorContext, orderId: string, body: RawRecord, context?: ApprovalAuditContext) { return this.decide(actor, orderId, (service, approvalId) => service.reject(actor as ApprovalActorContext, approvalId, body, context)); }
  async receive(actor: PurchaseOrderActorContext, orderId: string, body: RawRecord): Promise<PurchaseOrderReceipt> {
    const id = parseRequiredUuid(orderId, "purchaseOrderId");
    const scope = await this.scopeOf(actor);
    const parsed = parseReceivePurchaseOrderInput(body ?? {});
    return this.repository.withTransaction(actor.tenantId, async (store) => {
      const current = await findScoped(store, actor, scope, id);
      return store.receive({ tenantId: actor.tenantId, orderId: current.id, receivedBy: actor.userId, clientActionId: parsed.clientActionId, nfNumber: parsed.nfNumber, nfSeries: parsed.nfSeries, receivedAt: parsed.receivedAt, dueDate: parsed.dueDate, items: parsed.items });
    });
  }
  private async decide(actor: PurchaseOrderActorContext, orderId: string, decision: (service: ApprovalService, approvalId: string) => Promise<unknown>) {
    const current = await this.get(actor, orderId); if (current.status !== "submitted" || !current.approval_id) throw conflict("purchase_order_not_submitted", "Pedido não aguarda decisão.");
    await decision(await this.deps.resolveApprovals(), current.approval_id);
    return this.repository.withTenant(actor.tenantId, async (store) => syncDecision(store, (await store.findById(actor.tenantId, current.id)) ?? current));
  }
  private async submit(actor: PurchaseOrderActorContext, id: string) {
    const scope = await this.scopeOf(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const current = await findScoped(store, actor, scope, id); const at = new Date();
      const submitted = await store.transition({ tenantId: actor.tenantId, id, from: ["draft"], to: "submitted", at }); if (!submitted) throw notDraft(current.status);
      const approval = await store.requestApproval({ tenantId: actor.tenantId, entityType: "purchase_order", entityId: id, requestedByUserId: actor.userId, pendingReason: PENDING_REASON });
      return (await store.transition({ tenantId: actor.tenantId, id, from: ["submitted"], to: "submitted", approvalId: approval.id, at })) ?? submitted;
    });
  }
  private async transition(actor: PurchaseOrderActorContext, id: string, from: readonly PurchaseOrderStatus[], to: PurchaseOrderStatus) {
    const scope = await this.scopeOf(actor); return this.repository.withTenant(actor.tenantId, async (store) => { const current = await syncDecision(store, await findScoped(store, actor, scope, id)); const next = await store.transition({ tenantId: actor.tenantId, id, from, to, at: new Date() }); if (!next) throw conflict("invalid_status_change", `Pedido em ${current.status} não pode ir para ${to}.`); return next; });
  }
  private async updateDraft(actor: PurchaseOrderActorContext, id: string, body: RawRecord) {
    const patch: { -readonly [K in keyof UpdatePurchaseOrderDraftInput]?: UpdatePurchaseOrderDraftInput[K] } = {};
    if (hasField(body, "title", "title")) patch.title = parseTitle(body.title); if (hasField(body, "notes", "notes")) patch.notes = parseOptionalNotes(body.notes) ?? null;
    if (hasField(body, "items", "items")) {
      // A mesma regra que esconde o valor na resposta decide aqui; os itens gravados são lidos sob a trava do rascunho.
      if (await (this.deps.resolveCostsVisible ?? resolveCostsVisibleForActor)(actor)) patch.items = parseItems(body.items);
      else {
        const requested = parseItemsWithHiddenValue(body.items);
        patch.items = (stored) => keepHiddenUnitValues(stored, requested, hiddenValueRefusals);
      }
    }
    if (hasField(body, "vehicle_id", "vehicleId")) patch.vehicleId = parseOptionalUuid(readField(body, "vehicle_id", "vehicleId"), "vehicle_id") ?? null; if (hasField(body, "yard_id", "yardId")) patch.yardId = parseOptionalUuid(readField(body, "yard_id", "yardId"), "yard_id") ?? null;
    const supplierId = hasField(body, "supplier_id", "supplierId") ? parseRequiredUuid(readField(body, "supplier_id", "supplierId"), "supplier_id") : undefined;
    if (!Object.keys(patch).length && supplierId === undefined) throw new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "empty_update", "Nada para alterar.");
    const scope = await this.scopeOf(actor); if (patch.yardId !== undefined && !canAccessScopedResource(scope, { yardId: patch.yardId })) throw purchaseOrderReferenceNotFound("yard_id");
    if (supplierId) { const supplier = await this.deps.resolveSupplier(actor, supplierId); if (!supplier) throw purchaseOrderReferenceNotFound("supplier_id"); patch.supplierId = supplier.id; patch.supplierName = supplier.name; }
    if (patch.vehicleId) {
      // A viatura já gravada não é julgada de novo: quem muda só o resto do rascunho segue podendo.
      const current = await this.repository.withTenant(actor.tenantId, (store) => findScoped(store, actor, scope, id));
      if (current.vehicle_id !== patch.vehicleId) await this.assertVehicleReach(actor, patch.vehicleId);
    }
    return withReferenceErrors(() => this.repository.withTenant(actor.tenantId, async (store) => { const current = await findScoped(store, actor, scope, id); const next = await store.updateDraft({ tenantId: actor.tenantId, id, ...patch }, new Date()); if (!next) throw notDraft(current.status); return next; }));
  }
  private async assertVehicleReach(actor: PurchaseOrderActorContext, vehicleId: string): Promise<void> {
    const withinReach = this.deps.resolveVehicle ?? (await import("../vehicles/vehicle.service.js")).isVehicleWithinReach;
    if (!(await withinReach(actor, vehicleId))) throw purchaseOrderReferenceNotFound("vehicle_id");
  }

  private scopeOf(actor: PurchaseOrderActorContext): Promise<EffectiveUserAccessScope> { return resolveEffectiveActorAccessScope(this.deps.accessScopes, actor); }
}

async function findScoped(store: PurchaseOrderStore, actor: PurchaseOrderActorContext, scope: EffectiveUserAccessScope, id: string) { const order = await store.findById(actor.tenantId, id); if (!order || !canAccessScopedResource(scope, { yardId: order.yard_id })) throw purchaseOrderNotFound(); return order; }
/** O saldo a receber só vai para quem pode receber o pedido. */
function mayReadReceiptBalance(actor: PurchaseOrderActorContext): boolean {
  return actor.permissions.includes(PURCHASE_ORDER_PERMISSIONS.receive);
}
function withReceiptBalances(order: PurchaseOrder, balances: ReadonlyMap<string, string>): PurchaseOrder {
  return { ...order, items: order.items.map((item) => ({ ...item, remaining_quantity: balances.get(item.id) })) };
}

async function syncDecision(store: PurchaseOrderStore, order: PurchaseOrder): Promise<PurchaseOrder> { if (order.status !== "submitted" || !order.approval_id) return order; const status = await store.readApprovalStatus(order.tenant_id, order.approval_id); if (status !== "approved" && status !== "rejected") return order; return (await store.transition({ tenantId: order.tenant_id, id: order.id, from: ["submitted"], to: status, at: new Date() })) ?? order; }
/** Recusas de quem altera itens sem ver o valor; nenhuma mensagem traz o valor gravado. */
const hiddenValueRefusals: HiddenValueRefusals = {
  valueForbidden: (index) => new PurchaseOrderError(403, "PURCHASE_ORDER_FORBIDDEN", "hidden_unit_value_forbidden", "Você não vê o valor deste item e não pode alterá-lo.", `items[${index}].unit_value`),
  itemNotInDraft: (index) => new PurchaseOrderError(409, "PURCHASE_ORDER_CONFLICT", "item_not_in_draft", "O item não faz mais parte deste pedido. Atualize e tente de novo.", `items[${index}].id`),
  itemAmbiguous: (index) => new PurchaseOrderError(409, "PURCHASE_ORDER_CONFLICT", "purchase_item_ambiguous", "Não é possível identificar o item deste pedido. Atualize e informe o identificador.", `items[${index}].id`),
  valueRequired: (index) => new PurchaseOrderError(422, "PURCHASE_ORDER_INVALID", "money_must_be_string", "Informe o valor do item novo como texto decimal.", `items[${index}].unit_value`),
};
const conflict = (reason: string, message: string) => new PurchaseOrderError(409, "PURCHASE_ORDER_CONFLICT", reason, message);
const notDraft = (status: PurchaseOrderStatus) => conflict("purchase_order_not_draft", `Pedido em ${status} não pode ser alterado.`);
async function withReferenceErrors<T>(work: () => Promise<T>): Promise<T> { try { return await work(); } catch (error) { if (JSON.stringify(error).includes("P2003") || JSON.stringify(error).includes("23503")) throw purchaseOrderReferenceNotFound("reference"); throw error; } }

const memoryRepository = new InMemoryPurchaseOrderRepository(); let defaultServicePromise: Promise<PurchaseOrderService> | undefined;
export function createPurchaseOrderSupplierResolver(resolveLookup: () => Promise<{ get(actor: PurchaseOrderActorContext, id: string): Promise<{ readonly id: string; readonly name: string }> }>): PurchaseOrderSupplierResolver { return async (actor, id) => { const { SupplierError } = await import("../suppliers/supplier.types.js"); try { const supplier = await (await resolveLookup()).get(actor, id); return { id: supplier.id, name: supplier.name }; } catch (error) { if (error instanceof SupplierError && [400, 404].includes(error.statusCode)) return null; throw error; } }; }
const supplierResolver = createPurchaseOrderSupplierResolver(async () => (await import("../suppliers/supplier.service.js")).createDefaultSupplierService());
export function createMemoryPurchaseOrderService() { return new PurchaseOrderService(memoryRepository, { resolveSupplier: supplierResolver, accessScopes: getMemoryUserAccessScopeStoreForTests(), resolveApprovals: async () => (await import("../work-orders/approval.service.js")).createMemoryApprovalService() }); }
export async function createDefaultPurchaseOrderService() { if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryPurchaseOrderService(); defaultServicePromise ??= (async () => { const { prisma } = await import("../../database/prisma.js"); const { RlsPrismaPurchaseOrderRepository } = await import("./purchase-order-prisma.repository.js"); const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js"); return new PurchaseOrderService(new RlsPrismaPurchaseOrderRepository(prisma), { resolveSupplier: supplierResolver, accessScopes: new RlsUserAccessScopeRepository(prisma), resolveApprovals: async () => (await import("../work-orders/approval.service.js")).createDefaultApprovalService() }); })(); return defaultServicePromise; }
export function resetPurchaseOrderRuntimeForTests() { memoryRepository.reset(); defaultServicePromise = undefined; }
