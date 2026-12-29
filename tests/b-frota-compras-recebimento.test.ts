import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemoryApprovalService, resetApprovalRuntimeForTests } from "../src/modules/work-orders/approval.service.js";
import { InMemoryPurchaseOrderRepository } from "../src/modules/purchase-orders/purchase-order.repository.js";
import { PurchaseOrderError, type ReceivePurchaseOrderItemInput } from "../src/modules/purchase-orders/purchase-order.types.js";

// B-FROTA-COMPRAS fatia (c) — recebimento parcial com NF (caminho em memória). A prova de persistência,
// atomicidade e concorrência (POST /purchase-orders/:id/receive contra o Postgres RLS real) fica no
// b-frota-compras-db.test.ts e roda no GitHub (backend-postgres).

function seededOrder(orders: InMemoryPurchaseOrderRepository, tenantId: string) {
  return orders.create({
    tenantId, supplierId: randomUUID(), supplierName: "Fornecedor sintético", vehicleId: null, yardId: null,
    title: "Pedido sintético", notes: null, requestedBy: randomUUID(),
    items: [
      { inventoryItemId: randomUUID(), description: "Peça A", partNumber: null, quantity: "10.000", unitValue: "25.50" },
      { inventoryItemId: randomUUID(), description: "Peça B", partNumber: null, quantity: "5.000", unitValue: "10.00" },
    ],
  });
}

function doReceive(orders: InMemoryPurchaseOrderRepository, tenantId: string, orderId: string, clientActionId: string, items: readonly ReceivePurchaseOrderItemInput[]) {
  return orders.receive({
    tenantId, orderId, receivedBy: randomUUID(), clientActionId,
    nfNumber: "000123", nfSeries: "01", receivedAt: new Date("2026-12-28T12:00:00Z"), dueDate: new Date("2027-01-31T12:00:00Z"),
    items,
  });
}

const FINANCE = (tenantId: string) => ({ tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["purchase_orders:read", "purchase_orders:approve", "work_orders:approve"] });

test("[CA-05] recebimento recusa pedido sem aprovação durável (409 purchase_order_not_approved)", async (t) => {
  resetApprovalRuntimeForTests();
  const orders = new InMemoryPurchaseOrderRepository();
  t.after(() => orders.reset());
  const tenantId = randomUUID();
  const order = await seededOrder(orders, tenantId);
  await assert.rejects(
    () => doReceive(orders, tenantId, order.id, randomUUID(), [{ orderItemId: order.items[0]!.id, quantity: "1.000" }]),
    (e: unknown) => e instanceof PurchaseOrderError && e.reason === "purchase_order_not_approved",
  );
});

test("[CA-05] recebimento aceito gera valor do título = Σ quantidade × unitário e replay não duplica", async (t) => {
  resetApprovalRuntimeForTests();
  const approvals = createMemoryApprovalService();
  const orders = new InMemoryPurchaseOrderRepository();
  t.after(() => orders.reset());
  const tenantId = randomUUID();
  const order = await seededOrder(orders, tenantId);
  const approval = await orders.requestApproval({ tenantId, entityType: "purchase_order", entityId: order.id, requestedByUserId: randomUUID(), pendingReason: "Pedido." });
  await approvals.approve(FINANCE(tenantId) as never, approval.id, {});
  await orders.transition({ tenantId, id: order.id, from: ["draft"], to: "submitted", approvalId: approval.id, at: new Date() });

  const clientActionId = randomUUID();
  const first = await doReceive(orders, tenantId, order.id, clientActionId, [{ orderItemId: order.items[0]!.id, quantity: "4.000" }]);
  assert.equal(first.replayed, false);
  assert.equal(first.items.length, 1);
  // 4.000 × 25.50 = 102.00
  assert.equal(first.titleAmount, "102.00");

  // replay: MESMO clientActionId → devolve o mesmo id, replayed, sem nova escrita.
  const second = await doReceive(orders, tenantId, order.id, clientActionId, [{ orderItemId: order.items[0]!.id, quantity: "4.000" }]);
  assert.equal(second.id, first.id);
  assert.equal(second.replayed, true);
});

test("[CA-05] duas entregas somam sem exceder; excesso é 422 sem escrita parcial", async (t) => {
  resetApprovalRuntimeForTests();
  const approvals = createMemoryApprovalService();
  const orders = new InMemoryPurchaseOrderRepository();
  t.after(() => orders.reset());
  const tenantId = randomUUID();
  const order = await seededOrder(orders, tenantId);
  const approval = await orders.requestApproval({ tenantId, entityType: "purchase_order", entityId: order.id, requestedByUserId: randomUUID(), pendingReason: "Pedido." });
  await approvals.approve(FINANCE(tenantId) as never, approval.id, {});
  await orders.transition({ tenantId, id: order.id, from: ["draft"], to: "submitted", approvalId: approval.id, at: new Date() });

  const itemB = order.items[1]!; // quantidade 5.000
  await doReceive(orders, tenantId, order.id, randomUUID(), [{ orderItemId: itemB.id, quantity: "3.000" }]);
  const ok = await doReceive(orders, tenantId, order.id, randomUUID(), [{ orderItemId: itemB.id, quantity: "2.000" }]);
  assert.equal(ok.replayed, false);

  // exceder o restante → 422 e nada gravado.
  await assert.rejects(
    () => doReceive(orders, tenantId, order.id, randomUUID(), [{ orderItemId: itemB.id, quantity: "0.001" }]),
    (e: unknown) => e instanceof PurchaseOrderError && (e.reason === "receipt_quantity_exceeded" || e.reason === "over_receipt"),
  );
  // item que não pertence ao pedido → 422 receipt_item_not_in_order.
  await assert.rejects(
    () => doReceive(orders, tenantId, order.id, randomUUID(), [{ orderItemId: randomUUID(), quantity: "1.000" }]),
    (e: unknown) => e instanceof PurchaseOrderError && e.reason === "receipt_item_not_in_order",
  );
});