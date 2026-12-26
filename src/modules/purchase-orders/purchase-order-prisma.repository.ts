import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { PrismaApprovalRepository } from "../work-orders/approval-prisma.repository.js";
import type { ApprovalStatus, OperationalApproval, RequestOperationalApprovalInput } from "../work-orders/approval.types.js";
import type { PurchaseOrderRepository, PurchaseOrderStore, PurchaseOrderTransition } from "./purchase-order.repository.js";
import type { CreatePurchaseOrderInput, ListPurchaseOrdersInput, ListPurchaseOrdersResult, PurchaseOrder, PurchaseOrderItemInput, PurchaseOrderStatus, UpdatePurchaseOrderDraftInput } from "./purchase-order.types.js";

type Executor = PrismaClient | Prisma.TransactionClient;
const INCLUDE = { items: { orderBy: { position: "asc" } } } as const satisfies Prisma.PurchaseOrderInclude;
type Row = Prisma.PurchaseOrderGetPayload<{ include: typeof INCLUDE }>;

class PrismaPurchaseOrderStore implements PurchaseOrderStore {
  constructor(private readonly client: Executor) {}
  async findById(tenantId: string, id: string) { const row = await this.client.purchaseOrder.findFirst({ where: { tenant_id: tenantId, id }, include: INCLUDE }); return row ? map(row) : undefined; }
  async list(input: ListPurchaseOrdersInput): Promise<ListPurchaseOrdersResult> {
    const where: Prisma.PurchaseOrderWhereInput = { tenant_id: input.tenantId, ...(input.yardIds ? { yard_id: { in: [...input.yardIds] } } : {}), ...(input.status ? { status: input.status } : {}), ...(input.supplierId ? { supplier_id: input.supplierId } : {}) };
    const [rows, total] = await Promise.all([this.client.purchaseOrder.findMany({ where, include: INCLUDE, orderBy: [{ created_at: "desc" }, { id: "asc" }], skip: input.offset, take: input.limit }), this.client.purchaseOrder.count({ where })]);
    return { items: rows.map(map), total, limit: input.limit, offset: input.offset };
  }
  async create(input: CreatePurchaseOrderInput) {
    const row = await this.client.purchaseOrder.create({ data: { tenant_id: input.tenantId, supplier_id: input.supplierId, supplier_name: input.supplierName, vehicle_id: input.vehicleId, yard_id: input.yardId, title: input.title, notes: input.notes, requested_by: input.requestedBy } });
    await this.writeItems(input.tenantId, row.id, input.items); return this.mustFind(input.tenantId, row.id);
  }
  async updateDraft(input: UpdatePurchaseOrderDraftInput, at: Date) {
    const result = await this.client.purchaseOrder.updateMany({ where: { tenant_id: input.tenantId, id: input.id, status: "draft" }, data: { ...(input.supplierId !== undefined ? { supplier_id: input.supplierId, supplier_name: input.supplierName ?? null } : {}), ...(input.vehicleId !== undefined ? { vehicle_id: input.vehicleId } : {}), ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}), ...(input.title !== undefined ? { title: input.title } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}), updated_at: at } });
    if (!result.count) return undefined;
    // A gravação acima já trava o rascunho: os itens lidos aqui são os que valem até o fim da transação.
    if (input.items) { const items = typeof input.items === "function" ? input.items((await this.mustFind(input.tenantId, input.id)).items) : input.items; await this.client.purchaseOrderItem.deleteMany({ where: { tenant_id: input.tenantId, purchase_order_id: input.id } }); await this.writeItems(input.tenantId, input.id, items); } return this.mustFind(input.tenantId, input.id);
  }
  async transition(input: PurchaseOrderTransition) {
    const result = await this.client.purchaseOrder.updateMany({ where: { tenant_id: input.tenantId, id: input.id, status: { in: [...input.from] } }, data: { status: input.to, ...(input.approvalId !== undefined ? { approval_id: input.approvalId } : {}), ...(input.to === "submitted" ? { submitted_at: input.at } : {}), ...(["approved", "rejected"].includes(input.to) ? { decided_at: input.at } : {}), ...(input.to === "ordered" ? { ordered_at: input.at } : {}), ...(input.to === "canceled" ? { canceled_at: input.at } : {}), updated_at: input.at } });
    return result.count ? this.mustFind(input.tenantId, input.id) : undefined;
  }
  requestApproval(input: RequestOperationalApprovalInput): Promise<OperationalApproval> { return new PrismaApprovalRepository(this.client).request(input); }
  async readApprovalStatus(tenantId: string, approvalId: string): Promise<ApprovalStatus | undefined> { return (await this.client.operationalApproval.findFirst({ where: { tenant_id: tenantId, id: approvalId }, select: { status: true } }))?.status as ApprovalStatus | undefined; }
  private async writeItems(tenantId: string, orderId: string, items: readonly PurchaseOrderItemInput[]) { await this.client.purchaseOrderItem.createMany({ data: items.map((item, i) => ({ tenant_id: tenantId, purchase_order_id: orderId, position: i + 1, inventory_item_id: item.inventoryItemId, description: item.description, part_number: item.partNumber, quantity: new Prisma.Decimal(item.quantity), unit_value: new Prisma.Decimal(item.unitValue) })) }); }
  private async mustFind(tenantId: string, id: string) { const order = await this.findById(tenantId, id); if (!order) throw new Error("purchase_order_missing_after_write"); return order; }
}
export class RlsPrismaPurchaseOrderRepository implements PurchaseOrderRepository { constructor(private readonly prisma: PrismaClient) {} withTenant<T>(tenantId: string, work: (store: PurchaseOrderStore) => Promise<T>) { return withTenantRls(this.prisma, tenantId, (tx) => work(new PrismaPurchaseOrderStore(tx))); } }
function map(row: Row): PurchaseOrder { return { id: row.id, tenant_id: row.tenant_id, supplier_id: row.supplier_id, supplier_name: row.supplier_name, vehicle_id: row.vehicle_id, yard_id: row.yard_id, title: row.title, notes: row.notes, status: row.status as PurchaseOrderStatus, approval_id: row.approval_id, requested_by: row.requested_by, submitted_at: row.submitted_at, decided_at: row.decided_at, ordered_at: row.ordered_at, canceled_at: row.canceled_at, created_at: row.created_at, updated_at: row.updated_at, items: row.items.map((item) => ({ id: item.id, position: item.position, inventory_item_id: item.inventory_item_id, description: item.description, part_number: item.part_number, quantity: item.quantity.toFixed(3), unit_value: item.unit_value.toFixed(2) })) }; }
