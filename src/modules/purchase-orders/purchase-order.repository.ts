import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getMemoryApprovalRepository } from "../work-orders/approval.repository.js";
import type { ApprovalStatus, OperationalApproval, RequestOperationalApprovalInput } from "../work-orders/approval.types.js";
import { calculatePurchaseReceiptBalance } from "./purchase-receipt-balance.js";
import { purchaseOrderNotApproved, purchaseOrderNotFound, purchaseOrderReceiptItemNotInInventory, type CreatePurchaseOrderInput, type ListPurchaseOrdersInput, type ListPurchaseOrdersResult, type PurchaseOrder, type PurchaseOrderItem, type PurchaseOrderItemInput, type PurchaseOrderReceipt, type PurchaseOrderStatus, type ReceivePurchaseOrderInput, type ReceivePurchaseOrderItemInput, type UpdatePurchaseOrderDraftInput } from "./purchase-order.types.js";

export type PurchaseOrderTransition = { readonly tenantId: string; readonly id: string; readonly from: readonly PurchaseOrderStatus[]; readonly to: PurchaseOrderStatus; readonly approvalId?: string; readonly at: Date };
export interface PurchaseOrderStore {
  readDetails?(order: PurchaseOrder): Promise<Partial<PurchaseOrder>>;
  readReceiptBalances(tenantId: string, orders: readonly PurchaseOrder[]): Promise<ReadonlyMap<string, string>>;
  findById(tenantId: string, id: string): Promise<PurchaseOrder | undefined>;
  list(input: ListPurchaseOrdersInput): Promise<ListPurchaseOrdersResult>;
  create(input: CreatePurchaseOrderInput): Promise<PurchaseOrder>;
  updateDraft(input: UpdatePurchaseOrderDraftInput, at: Date): Promise<PurchaseOrder | undefined>;
  transition(input: PurchaseOrderTransition): Promise<PurchaseOrder | undefined>;
  requestApproval(input: RequestOperationalApprovalInput): Promise<OperationalApproval>;
  readApprovalStatus(tenantId: string, approvalId: string): Promise<ApprovalStatus | undefined>;
  receive(input: ReceivePurchaseOrderInput): Promise<PurchaseOrderReceipt>;
}
export interface PurchaseOrderRepository {
  withTenant<T>(tenantId: string, work: (store: PurchaseOrderStore) => Promise<T>): Promise<T>;
  withTransaction<T>(tenantId: string, work: (store: PurchaseOrderStore) => Promise<T>): Promise<T>;
  reset?(): void;
}
type MemoryOrder = Omit<PurchaseOrder, "items"> & { items: PurchaseOrderItem[] };

export class InMemoryPurchaseOrderRepository implements PurchaseOrderRepository, PurchaseOrderStore {
  private readonly orders = new Map<string, MemoryOrder>();
  private readonly receipts = new Map<string, PurchaseOrderReceipt>();
  constructor(private readonly approvals = getMemoryApprovalRepository()) {}
  withTenant<T>(_tenantId: string, work: (store: PurchaseOrderStore) => Promise<T>): Promise<T> { return work(this); }
  withTransaction<T>(tenantId: string, work: (store: PurchaseOrderStore) => Promise<T>): Promise<T> {
    return this.withTenant(tenantId, work);
  }

  reset(): void {
    for (const order of this.orders.values()) {
      this.approvals.setPurchaseCreator(order.tenant_id, "purchase_order", order.id, null);
    }
    this.orders.clear();
    this.receipts.clear();
  }
  async findById(tenantId: string, id: string) { const order = this.orders.get(id); return order?.tenant_id === tenantId ? clone(order) : undefined; }
  async list(input: ListPurchaseOrdersInput): Promise<ListPurchaseOrdersResult> {
    const yards = input.yardIds ? new Set(input.yardIds) : undefined;
    const all = [...this.orders.values()].filter((o) => o.tenant_id === input.tenantId)
      .filter((o) => !yards || (o.yard_id !== null && yards.has(o.yard_id)))
      .filter((o) => !input.status || o.status === input.status)
      .filter((o) => !input.supplierId || o.supplier_id === input.supplierId)
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || a.id.localeCompare(b.id));
    return { items: all.slice(input.offset, input.offset + input.limit).map(clone), total: all.length, limit: input.limit, offset: input.offset };
  }
  async create(input: CreatePurchaseOrderInput): Promise<PurchaseOrder> {
    const now = new Date();
    const order: MemoryOrder = { id: randomUUID(), tenant_id: input.tenantId, supplier_id: input.supplierId, supplier_name: input.supplierName, vehicle_id: input.vehicleId, yard_id: input.yardId, title: input.title, notes: input.notes, status: "draft", approval_id: null, requested_by: input.requestedBy, submitted_at: null, decided_at: null, ordered_at: null, canceled_at: null, created_at: now, updated_at: now, items: toItems(input.items) };
    this.orders.set(order.id, order);
    this.approvals.setPurchaseCreator(order.tenant_id, "purchase_order", order.id, order.requested_by, order.yard_id);
    return clone(order);
  }
  async updateDraft(input: UpdatePurchaseOrderDraftInput, at: Date): Promise<PurchaseOrder | undefined> {
    const current = this.orders.get(input.id); if (!current || current.tenant_id !== input.tenantId || current.status !== "draft") return undefined;
    const next: MemoryOrder = { ...current, ...(input.supplierId !== undefined ? { supplier_id: input.supplierId, supplier_name: input.supplierName ?? null } : {}), ...(input.vehicleId !== undefined ? { vehicle_id: input.vehicleId } : {}), ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}), ...(input.title !== undefined ? { title: input.title } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}), items: input.items ? toItems(typeof input.items === "function" ? input.items(clone(current).items) : input.items) : current.items, updated_at: at };
    this.orders.set(next.id, next);
    this.approvals.setPurchaseCreator(next.tenant_id, "purchase_order", next.id, next.requested_by, next.yard_id);
    return clone(next);
  }
  async transition(input: PurchaseOrderTransition): Promise<PurchaseOrder | undefined> {
    const current = this.orders.get(input.id); if (!current || current.tenant_id !== input.tenantId || !input.from.includes(current.status)) return undefined;
    const next: MemoryOrder = { ...current, status: input.to, ...(input.approvalId !== undefined ? { approval_id: input.approvalId } : {}), ...(input.to === "submitted" ? { submitted_at: input.at } : {}), ...(["approved", "rejected"].includes(input.to) ? { decided_at: input.at } : {}), ...(input.to === "ordered" ? { ordered_at: input.at } : {}), ...(input.to === "canceled" ? { canceled_at: input.at } : {}), updated_at: input.at };
    this.orders.set(next.id, next); return clone(next);
  }
  requestApproval(input: RequestOperationalApprovalInput) { return this.approvals.request(input); }
  async readApprovalStatus(tenantId: string, approvalId: string) { return (await this.approvals.findById(tenantId, approvalId))?.status; }
  async readReceiptBalances(tenantId: string, orders: readonly PurchaseOrder[]): Promise<ReadonlyMap<string, string>> {
    const items = orders.flatMap((order) => order.items);
    const previous = orders.flatMap((order) => previousReceiptLines(this.receipts, tenantId, order.id));
    return calculatePurchaseReceiptBalance(items, previous, []);
  }
  async receive(input: ReceivePurchaseOrderInput): Promise<PurchaseOrderReceipt> {
    const order = await this.findById(input.tenantId, input.orderId);
    if (!order) throw purchaseOrderNotFound();
    const replayKey = `${input.tenantId}:${input.orderId}:${input.clientActionId}`;
    const existing = this.receipts.get(replayKey);
    if (existing) return { ...existing, replayed: true };
    if (order.status === "canceled") throw purchaseOrderNotApproved();
    const approval = order.approval_id ? await this.readApprovalStatus(input.tenantId, order.approval_id) : undefined;
    if (approval !== "approved") throw purchaseOrderNotApproved();
    const previous = previousReceiptLines(this.receipts, input.tenantId, input.orderId);
    calculatePurchaseReceiptBalance(order.items, previous, input.items);
    // CA-05/E-FIX-C-01.2 — uma entrada de estoque POR ITEM: sem vínculo de estoque, sem recebimento.
    for (const line of input.items) {
      const orderItem = order.items.find((item) => item.id === line.orderItemId);
      if (!orderItem || orderItem.inventory_item_id === null) throw purchaseOrderReceiptItemNotInInventory();
    }
    const titleAmount = totalReceived(order.items, input.items);
    const now = new Date();
    const receipt: PurchaseOrderReceipt = {
      id: randomUUID(), tenantId: input.tenantId, purchaseOrderId: input.orderId, clientActionId: input.clientActionId,
      nfNumber: input.nfNumber || null, nfSeries: input.nfSeries || null, receivedAt: input.receivedAt, receivedBy: input.receivedBy,
      createdAt: now, replayed: false, items: input.items.map((item) => ({ id: randomUUID(), purchaseOrderItemId: item.orderItemId, quantity: item.quantity })),
      titleId: null, titleAmount,
    };
    this.receipts.set(replayKey, receipt);
    this.orders.set(order.id, { ...order, status: "received", updated_at: now, items: [...order.items] });
    return receipt;
  }
}

const toItems = (items: readonly PurchaseOrderItemInput[]): PurchaseOrderItem[] => items.map((item, index) => ({ id: randomUUID(), position: index + 1, inventory_item_id: item.inventoryItemId, description: item.description, part_number: item.partNumber, quantity: item.quantity, unit_value: item.unitValue }));
function clone(order: MemoryOrder): PurchaseOrder { return { ...order, items: order.items.map((item) => ({ ...item })) }; }
function previousReceiptLines(receipts: ReadonlyMap<string, PurchaseOrderReceipt>, tenantId: string, orderId: string): Array<{ orderItemId: string; quantity: string }> {
  const lines: Array<{ orderItemId: string; quantity: string }> = [];
  for (const receipt of receipts.values()) {
    if (receipt.tenantId !== tenantId || receipt.purchaseOrderId !== orderId) continue;
    for (const item of receipt.items) lines.push({ orderItemId: item.purchaseOrderItemId, quantity: item.quantity });
  }
  return lines;
}
function totalReceived(orderItems: readonly PurchaseOrderItem[], received: readonly ReceivePurchaseOrderItemInput[]): string {
  const unitValue = new Map(orderItems.map((item) => [item.id, new Prisma.Decimal(item.unit_value)]));
  let total = new Prisma.Decimal(0);
  for (const line of received) {
    const unit = unitValue.get(line.orderItemId);
    if (unit) total = total.plus(new Prisma.Decimal(line.quantity).times(unit));
  }
  return total.toDecimalPlaces(2).toFixed(2);
}
