import { Prisma, type PrismaClient } from "@prisma/client";
import { deriveBusinessDate, deriveCompetencia } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import { PrismaFinancialTitleRepository } from "../financial-titles/financial-title-prisma.repository.js";
import { signQuantity } from "../inventory/inventory.calculations.js";
import { PrismaInventoryRepository } from "../inventory/inventory-prisma.repository.js";
import { PrismaApprovalRepository } from "../work-orders/approval-prisma.repository.js";
import type { ApprovalStatus, OperationalApproval, RequestOperationalApprovalInput } from "../work-orders/approval.types.js";
import { calculatePurchaseReceiptBalance } from "./purchase-receipt-balance.js";
import type { PurchaseOrderRepository, PurchaseOrderStore, PurchaseOrderTransition } from "./purchase-order.repository.js";
import { purchaseOrderNotApproved, purchaseOrderNotFound, purchaseOrderReceiptItemNotInInventory, type CreatePurchaseOrderInput, type ListPurchaseOrdersInput, type ListPurchaseOrdersResult, type PurchaseOrder, type PurchaseOrderItemInput, type PurchaseOrderReceipt, type PurchaseOrderStatus, type ReceivePurchaseOrderInput, type UpdatePurchaseOrderDraftInput } from "./purchase-order.types.js";

type Executor = Prisma.TransactionClient;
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
  async readDetails(order: PurchaseOrder): Promise<Partial<PurchaseOrder>> {
    const row = await this.client.purchaseOrder.findFirst({
      where: { tenant_id: order.tenant_id, id: order.id },
      select: {
        yard: { select: { name: true } },
        requester: { select: { name: true } },
        approval: { select: { status: true, decided_by: { select: { name: true } } } },
        items: { select: { id: true, inventory_item: { select: { unit: true } } } },
        receipts: {
          where: { tenant_id: order.tenant_id },
          select: { id: true, nf_number: true, nf_series: true },
          orderBy: [{ received_at: "desc" }, { id: "asc" }],
        },
      },
    });
    if (!row) return {};
    const titles = row.receipts.length ? await this.client.financialTitle.findMany({
      where: {
        tenant_id: order.tenant_id, yard_id: order.yard_id, direction: "payable", source_type: "purchase_order_receipt",
        source_id: { in: row.receipts.map(({ id }) => id) }, deleted_at: null,
      },
      select: { source_id: true, due_date: true },
    }) : [];
    const dueDates = new Map(titles.map((title) => [title.source_id, deriveBusinessDate(title.due_date)]));
    const units = new Map(row.items.map((item) => [item.id, item.inventory_item?.unit]));
    return {
      yard_name: row.yard?.name ?? null,
      requester_name: row.requester.name,
      items: order.items.map((item) => ({ ...item, unit: units.get(item.id) })),
      approver_name: row.approval?.status === "approved" ? row.approval.decided_by?.name ?? null : null,
      receipts: row.receipts.map((receipt) => ({
        number: receipt.nf_number, series: receipt.nf_series, dueDate: dueDates.get(receipt.id) ?? null,
      })),
    };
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
  async readReceiptBalances(tenantId: string, orders: readonly PurchaseOrder[]): Promise<ReadonlyMap<string, string>> {
    if (!orders.length) return new Map();
    const lines = await this.client.purchaseOrderReceiptItem.findMany({
      where: { tenant_id: tenantId, receipt: { purchase_order_id: { in: orders.map(({ id }) => id) } } },
      select: { purchase_order_item_id: true, quantity: true },
    });
    return calculatePurchaseReceiptBalance(
      orders.flatMap((order) => order.items),
      lines.map((line) => ({ orderItemId: line.purchase_order_item_id, quantity: line.quantity.toFixed(3) })),
      [],
    );
  }

  private async readPriorReceiptLines(tenantId: string, orderId: string) {
    const lines = await this.client.purchaseOrderReceiptItem.findMany({
      where: { tenant_id: tenantId, receipt: { purchase_order_id: orderId } },
      select: { purchase_order_item_id: true, quantity: true },
    });
    return lines.map((line) => ({ orderItemId: line.purchase_order_item_id, quantity: line.quantity.toFixed(3) }));
  }
  // B-FROTA-COMPRAS fatia (c) — recebimento parcial com NF. Este store já roda DENTRO de withTenantRls
  // (uma única transação): usa o tx para tudo, sem transação própria nem Prisma raiz. A origem da conta a pagar
  // é `purchase_order_receipt`; a entrada de estoque é `purchase_order_receipt_item` (índice
  // stock_movements_source_active_key garante UMA entrada por item no banco).
  async receive(input: ReceivePurchaseOrderInput): Promise<PurchaseOrderReceipt> {
    return this.receiveInTransaction(this.client, input);
  }

  private async receiveInTransaction(tx: Prisma.TransactionClient, input: ReceivePurchaseOrderInput): Promise<PurchaseOrderReceipt> {
    const effectClient = tx;
    const locked = await tx.$queryRaw<Array<{ id: string; supplier_id: string; supplier_name: string | null; yard_id: string | null; status: string }>>`
      SELECT id, supplier_id, supplier_name, yard_id, status FROM purchase_orders
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.orderId}::uuid FOR UPDATE`;
    if (locked.length === 0) throw purchaseOrderNotFound();
    const order = locked[0];

    const approval = await tx.operationalApproval.findFirst({
      where: { tenant_id: input.tenantId, entity_type: "purchase_order", entity_id: input.orderId, status: "approved" },
      select: { decided_by_user_id: true, requested_by_user_id: true },
    });
    if (!approval || approval.decided_by_user_id === approval.requested_by_user_id) throw purchaseOrderNotApproved();

    const existing = await this.findReceiptByClientAction(tx, input.tenantId, input.orderId, input.clientActionId);
    if (existing) {
      const title = await tx.financialTitle.findFirst({ where: { tenant_id: input.tenantId, source_type: "purchase_order_receipt", source_id: existing.id }, select: { id: true, amount: true } });
      return mapReceipt(existing, true, title?.id ?? null, title?.amount.toFixed(2) ?? "0.00");
    }
    if (order.status === "canceled") throw purchaseOrderNotApproved();

    const orderItems = await tx.purchaseOrderItem.findMany({ where: { tenant_id: input.tenantId, purchase_order_id: input.orderId } });
    calculatePurchaseReceiptBalance(
      orderItems.map((item) => ({ id: item.id, quantity: item.quantity.toFixed(3) })),
      await this.readPriorReceiptLines(input.tenantId, input.orderId),
      input.items,
    );

    // CA-05/E-FIX-C-01.2 — uma entrada de estoque POR ITEM: item sem vínculo de estoque não pode ser recebido
    // (fecha o invariante "título sempre acompanhado da entrada correspondente", nunca título sem entrada).
    const orderItemById = new Map(orderItems.map((item) => [item.id, item]));
    for (const line of input.items) {
      const orderItem = orderItemById.get(line.orderItemId);
      if (!orderItem || orderItem.inventory_item_id === null) throw purchaseOrderReceiptItemNotInInventory();
    }

    const unitByItem = new Map(orderItems.map((item) => [item.id, item.unit_value]));
    let amount = new Prisma.Decimal(0);
    for (const line of input.items) { const unit = unitByItem.get(line.orderItemId); if (unit) amount = amount.plus(new Prisma.Decimal(line.quantity).times(unit)); }
    const titleAmount = amount.toDecimalPlaces(2);

    const receipt = await tx.purchaseOrderReceipt.create({
      data: {
        tenant_id: input.tenantId, purchase_order_id: input.orderId, client_action_id: input.clientActionId,
        nf_number: input.nfNumber || null, nf_series: input.nfSeries || null, received_at: input.receivedAt, received_by: input.receivedBy,
        items: { create: input.items.map((line) => ({ tenant_id: input.tenantId, purchase_order_item_id: line.orderItemId, quantity: new Prisma.Decimal(line.quantity) })) },
      },
      include: { items: { orderBy: { purchase_order_item_id: "asc" } } },
    });

    // G4 — escritor canônico de estoque (inventory-prisma.repository.ts, único na allowlist D1), no MESMO
    // executor da transação do recebimento: trava o item (FOR UPDATE), guarda o saldo e recalcula o custo médio.
    const inventory = new PrismaInventoryRepository(effectClient);
    for (const line of input.items) {
      const orderItem = orderItemById.get(line.orderItemId)!;
      const receiptItem = receipt.items.find((ri) => ri.purchase_order_item_id === line.orderItemId);
      if (!receiptItem) throw purchaseOrderReceiptItemNotInInventory();
      const movement = await inventory.createMovement({
        tenantId: input.tenantId,
        itemId: orderItem.inventory_item_id!,
        type: "entrada",
        quantidadeSinalizada: signQuantity("entrada", new Prisma.Decimal(line.quantity).toNumber()),
        unitCost: new Prisma.Decimal(orderItem.unit_value).toNumber(),
        custody: { custodyType: "base" },
        sourceType: "purchase_order_receipt_item",
        sourceId: receiptItem.id,
        createdBy: input.receivedBy,
      });
      if (!movement) throw purchaseOrderReceiptItemNotInInventory();
    }

    const title = await PrismaFinancialTitleRepository.createForSource(effectClient, {
      tenantId: input.tenantId, direction: "payable", partyType: "supplier", partyId: order.supplier_id,
      partyName: order.supplier_name ?? "Fornecedor", amount: titleAmount, currency: "BRL",
      issueDate: input.receivedAt, dueDate: input.dueDate, competencia: deriveCompetencia(input.receivedAt),
      sourceType: "purchase_order_receipt", sourceId: receipt.id, yardId: order.yard_id ?? undefined,
      description: "Recebimento de pedido de compra", status: "open", createdBy: input.receivedBy,
    });

    // CA-05/R3-2 — o estado `received` conclui o ciclo do pedido (E-FIX-C-01.2 "estado do pedido").
    await tx.purchaseOrder.updateMany({ where: { tenant_id: input.tenantId, id: input.orderId }, data: { status: "received" } });

    return mapReceipt(receipt, false, title.id, titleAmount.toFixed(2));
  }
  private async findReceiptByClientAction(tx: Executor, tenantId: string, orderId: string, clientActionId: string) {
    return tx.purchaseOrderReceipt.findUnique({ where: { tenant_id_purchase_order_id_client_action_id: { tenant_id: tenantId, purchase_order_id: orderId, client_action_id: clientActionId } }, include: { items: { orderBy: { purchase_order_item_id: "asc" } } } });
  }
  private async writeItems(tenantId: string, orderId: string, items: readonly PurchaseOrderItemInput[]) { await this.client.purchaseOrderItem.createMany({ data: items.map((item, i) => ({ tenant_id: tenantId, purchase_order_id: orderId, position: i + 1, inventory_item_id: item.inventoryItemId, description: item.description, part_number: item.partNumber, quantity: new Prisma.Decimal(item.quantity), unit_value: new Prisma.Decimal(item.unitValue) })) }); }
  private async mustFind(tenantId: string, id: string) { const order = await this.findById(tenantId, id); if (!order) throw new Error("purchase_order_missing_after_write"); return order; }
}
export class RlsPrismaPurchaseOrderRepository implements PurchaseOrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  withTenant<T>(tenantId: string, work: (store: PurchaseOrderStore) => Promise<T>): Promise<T> {
    return this.withTransaction(tenantId, work);
  }

  withTransaction<T>(tenantId: string, work: (store: PurchaseOrderStore) => Promise<T>): Promise<T> {
    return withTenantRls(this.prisma, tenantId, (tx) => work(new PrismaPurchaseOrderStore(tx)));
  }
}
function map(row: Row): PurchaseOrder { return { id: row.id, tenant_id: row.tenant_id, supplier_id: row.supplier_id, supplier_name: row.supplier_name, vehicle_id: row.vehicle_id, yard_id: row.yard_id, title: row.title, notes: row.notes, status: row.status as PurchaseOrderStatus, approval_id: row.approval_id, requested_by: row.requested_by, submitted_at: row.submitted_at, decided_at: row.decided_at, ordered_at: row.ordered_at, canceled_at: row.canceled_at, created_at: row.created_at, updated_at: row.updated_at, items: row.items.map((item) => ({ id: item.id, position: item.position, inventory_item_id: item.inventory_item_id, description: item.description, part_number: item.part_number, quantity: item.quantity.toFixed(3), unit_value: item.unit_value.toFixed(2) })) }; }

type ReceiptRow = Prisma.PurchaseOrderReceiptGetPayload<{ include: { items: true } }>;
function mapReceipt(row: ReceiptRow, replayed: boolean, titleId: string | null, titleAmount: string): PurchaseOrderReceipt {
  return {
    id: row.id, tenantId: row.tenant_id, purchaseOrderId: row.purchase_order_id, clientActionId: row.client_action_id,
    nfNumber: row.nf_number, nfSeries: row.nf_series, receivedAt: row.received_at, receivedBy: row.received_by, createdAt: row.created_at,
    replayed, items: row.items.map((item) => ({ id: item.id, purchaseOrderItemId: item.purchase_order_item_id, quantity: item.quantity.toFixed(3) })),
    titleId, titleAmount,
  };
}
