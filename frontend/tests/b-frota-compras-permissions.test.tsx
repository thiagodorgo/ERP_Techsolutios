import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { PurchaseOrdersContent } from "../src/modules/fleet/purchasing/pages/PurchaseOrdersPage";
import { canPurchaseOrderAction, PURCHASE_ORDER_PERMISSIONS } from "../src/modules/fleet/purchasing/permissions";

const order = { id: "po-1", title: "Filtros", supplierName: "Fornecedor", status: "submitted", canDecide: true, createdAt: "2026-12-21T00:00:00Z", items: [{ id: "i-1", description: "Filtro", quantity: "2.000", unitValue: "19.90" }] };
test("[CA-08] pedidos e ações não aparecem sem a mesma permissão da rota", () => {
  assert.equal(PURCHASE_ORDER_PERMISSIONS.read, "purchase_orders:read");
  assert.equal(canPurchaseOrderAction([], PURCHASE_ORDER_PERMISSIONS.read), false);
  const denied = renderToString(<PurchaseOrdersContent expandedId="po-1" items={[order]} permissions={[]} />);
  assert.doesNotMatch(denied, /Editar|Enviar|Aprovar|Rejeitar|Receber/);
  const approver = renderToString(<PurchaseOrdersContent expandedId="po-1" items={[order]} permissions={[PURCHASE_ORDER_PERMISSIONS.approve]} />);
  assert.match(approver, /Aprovar/); assert.match(approver, /Rejeitar/); assert.doesNotMatch(approver, /Receber/);
});
test("[CA-05/08] receber aparece só para quem tem a chave e item com saldo", () => {
  const ordered = {
    ...order,
    status: "ordered",
    items: [{ ...order.items[0]!, inventoryItemId: "estoque-1", remainingQuantity: "1.000" }],
  };
  const render = (item: typeof ordered, permissions: readonly string[]) => renderToString(<PurchaseOrdersContent expandedId="po-1" items={[item]} permissions={permissions} />);
  assert.doesNotMatch(render(ordered, []), /Receber/);
  assert.doesNotMatch(render({ ...ordered, status: "submitted" }, [PURCHASE_ORDER_PERMISSIONS.receive]), /Receber/);
  assert.doesNotMatch(render({ ...ordered, items: [{ ...ordered.items[0]!, remainingQuantity: "0.000" }] }, [PURCHASE_ORDER_PERMISSIONS.receive]), /Receber/);
  assert.match(render(ordered, [PURCHASE_ORDER_PERMISSIONS.receive]), /Receber/);
  assert.match(render({ ...ordered, status: "received" }, [PURCHASE_ORDER_PERMISSIONS.receive]), /Receber/);
});
test("P-VOTOS-2512-2: quem não vê o custo recebe valor nulo e a tela mostra o traço, como no estoque", () => {
  const html = renderToString(<PurchaseOrdersContent expandedId="po-1" items={[{ ...order, items: [{ ...order.items[0]!, unitValue: null }] }]} permissions={[]} />);
  assert.doesNotMatch(html, /R\$|null/);
  assert.match(html, /—/);
});
