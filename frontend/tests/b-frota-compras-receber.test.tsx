import assert from "node:assert/strict";
import test from "node:test";

import { button, calls, dialog, json, mount, plain, press, rows, uuid } from "./helpers/finance-live";
import { byId, change, submit } from "./helpers/fill";

const { PurchaseOrdersPage } = await import("../src/modules/fleet/purchasing/pages/PurchaseOrdersPage");

test("[CA-05] recebimento parcial envia nota, vencimento escolhido e só os itens recebidos", async () => {
  const id = uuid(51);
  const item = { id: uuid(52), inventoryItemId: uuid(53), description: "Filtro", quantity: "10.000", remainingQuantity: "7.000", unitValue: null };
  const order = { id, title: "Filtros para oficina", supplierName: "Fornecedor de teste", status: "received", createdAt: "2026-12-21T00:00:00Z", items: [item] };
  let posts = 0;
  const screen = await mount(PurchaseOrdersPage, {
    url: "/fleet/purchase-orders",
    permissions: ["screen:fleet.purchase-orders", "purchase_orders:read", "purchase_orders:receive"],
    respond: (call) => {
      if (call.path === "/purchase-orders") return json(200, { items: [order] });
      if (call.path === `/purchase-orders/${id}`) return json(200, { data: order });
      if (call.path === `/purchase-orders/${id}/receive` && call.method === "POST") {
        posts += 1;
        if (posts === 1) return json(503, { error: { message: "Indisponível" } });
        return json(201, { data: { id: uuid(54), titleId: uuid(55), titleAmount: null } });
      }
      return undefined;
    },
  });
  try {
    await press(rows(screen.container)[0]);
    assert.match(plain(screen.container), /Recebido em parte/);
    assert.match(plain(screen.container), /10 un.*3 un.*7 un.*sem preço/s);
    const receive = button(screen.container, "Receber");
    assert.ok(receive, "o recebimento seguinte pode ser registrado no pedido com saldo");
    await press(receive);
    const form = dialog(screen.container)!;
    await change(byId(form, "purchase-receipt-number"), { value: "000123" });
    await change(byId(form, "purchase-receipt-series"), { value: "01" });
    await change(byId(form, "purchase-receipt-date"), { value: "2026-12-30" });
    await change(byId(form, "purchase-receipt-due-date"), { value: "2027-01-15" });
    await change(byId(form, `purchase-receipt-quantity-${item.id}`), { value: "2,500" });
    await submit(form);
    assert.match(plain(form), /Tente novamente/);
    await submit(form);
    const writes = calls.filter((call) => call.method === "POST");
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0].body, writes[1].body);
    assert.deepEqual(writes[1].body.items, [{ orderItemId: item.id, quantity: "2.500" }]);
    assert.equal(writes[1].body.nf_number, "000123");
    assert.equal(writes[1].body.nf_series, "01");
    assert.equal(writes[1].body.received_at, "2026-12-30");
    assert.equal(writes[1].body.due_date, "2027-01-15");
    assert.match(plain(screen.container), /Recebimento registrado/);
    assert.doesNotMatch(plain(screen.container), /R\$/);
  } finally {
    await screen.unmount();
  }
});

for (const kind of ["quotes", "orders"] as const) {
  test(`[CA-03/05] abre o formulário e cria ${kind === "quotes" ? "cotação" : "pedido"} com valores em texto decimal`, async () => {
    const member = kind === "quotes" ? "purchase_quotes" : "purchase_orders";
    const path = kind === "quotes" ? "/purchase-quotes" : "/purchase-orders";
    const supplier = { id: uuid(61), name: "Distribuidora A", active: true, isActive: true };
    const yard = { id: uuid(62), name: "Pátio A", address: "Endereço de exemplo", active: true, isActive: true };
    const screen = await mount(PurchaseOrdersPage, {
      url: "/fleet/purchase-orders",
      permissions: ["screen:fleet.purchase-orders", "purchase_orders:read", `${member}:read`, `${member}:create`, ...(kind === "quotes" ? ["screen:fleet.purchase-quotes"] : []), "suppliers:read", "yard:read"],
      respond: (call) => {
        if (call.path === "/suppliers") return json(200, { items: [supplier] });
        if (call.path === "/yards") return json(200, { items: [yard] });
        if (call.path === path && call.method === "POST") return json(201, { data: { id: uuid(63), ...call.body, status: "draft" } });
        if (call.path === "/purchase-orders" || call.path === "/purchase-quotes") return json(200, { items: [] });
        return undefined;
      },
    });
    try {
      if (kind === "quotes") await press(button(screen.container, "Cotações"));
      await press(button(screen.container, kind === "quotes" ? "Nova cotação" : "Novo pedido"));
      const form = dialog(screen.container);
      assert.ok(form, "o botão abre um formulário de cadastro");
      await change(byId(form, "purchase-draft-title"), { value: "Filtros" });
      await change(byId(form, "purchase-draft-supplier"), { value: supplier.id });
      await change(byId(form, "purchase-draft-yard"), { value: yard.id });
      await change(byId(form, "purchase-draft-description-0"), { value: "Filtro de óleo" });
      await change(byId(form, "purchase-draft-quantity-0"), { value: "2,500" });
      await change(byId(form, "purchase-draft-value-0"), { value: "19,90" });
      await submit(form);

      const write = calls.find((call) => call.method === "POST" && call.path === path);
      assert.equal(write?.body.supplierId, supplier.id);
      assert.equal(write?.body.yardId, yard.id);
      assert.equal(write?.body.items[0].quantity, "2.500");
      assert.equal(write?.body.items[0].unitValue, "19.90");
    } finally {
      await screen.unmount();
    }
  });
}

test("[CA-03] comparação mostra quantidade, valor unitário e total de cada fornecedor", async () => {
  const first = { id: uuid(71), title: "Cotação do filtro A", supplierName: "Distribuidora A", status: "approved", total: "37.00",
    items: [{ id: uuid(72), description: "Filtro", partNumber: "F-10", quantity: "2.000", unitValue: "18.50" }] };
  const second = { id: uuid(73), title: "Cotação do filtro B", supplierName: "Distribuidora B", status: "approved", total: "29.10",
    items: [{ id: uuid(74), description: "Filtro", partNumber: "F-10", quantity: "3.000", unitValue: "9.70" }] };
  const screen = await mount(PurchaseOrdersPage, {
    url: "/fleet/purchase-orders",
    permissions: ["screen:fleet.purchase-orders", "purchase_orders:read", "purchase_quotes:read", "screen:fleet.purchase-quotes"],
    respond: (call) => {
      if (call.path === "/purchase-orders") return json(200, { items: [] });
      if (call.path === "/purchase-quotes") return json(200, { items: [first, second] });
      return undefined;
    },
  });
  try {
    await press(button(screen.container, "Cotações"));
    await press(rows(screen.container)[0]);
    await press(button(screen.container, "Comparar"));
    await press(rows(screen.container)[1]);
    await press(button(screen.container, "Comparar"));
    assert.match(plain(screen.container), /Filtro \(F-10\).*R\$ 18,50.*R\$ 9,70.*Total da cotação.*R\$ 37,00.*R\$ 29,10/s);
    assert.equal(button(screen.container, "Nova cotação"), undefined);
  } finally {
    await screen.unmount();
  }
});

test("[CA-04] cotação só oferece decisão quando o detalhe confirma alçada e segregação", async () => {
  const first = { id: uuid(81), title: "Cotação que eu enviei", supplierName: "Distribuidora A", status: "submitted", total: "30.00", items: [] };
  const second = { id: uuid(82), title: "Cotação de outra pessoa", supplierName: "Distribuidora B", status: "submitted", total: "20.00", items: [] };
  const screen = await mount(PurchaseOrdersPage, {
    url: "/fleet/purchase-orders",
    permissions: ["screen:fleet.purchase-orders", "purchase_orders:read", "purchase_quotes:read", "screen:fleet.purchase-quotes", "purchase_quotes:approve"],
    respond: (call) => {
      if (call.path === "/purchase-orders") return json(200, { items: [] });
      if (call.path === "/purchase-quotes") return json(200, { items: [first, second] });
      if (call.path === `/purchase-quotes/${first.id}`) return json(200, { data: { ...first, canDecide: false } });
      if (call.path === `/purchase-quotes/${second.id}`) return json(200, { data: { ...second, canDecide: true } });
      if (call.path === `/purchase-quotes/${second.id}/approve`) return json(200, { data: { ...second, status: "approved" } });
      return undefined;
    },
  });
  try {
    await press(button(screen.container, "Cotações"));
    await press(rows(screen.container)[0]);
    assert.equal(Boolean(button(screen.container, "Aprovar")), false, "quem enviou a cotação não vê a ação de aprovar");
    await press(rows(screen.container)[1]);
    await press(button(screen.container, "Aprovar"));
    assert.deepEqual(calls.filter((call) => call.method === "POST").map((call) => call.path), [`/purchase-quotes/${second.id}/approve`]);
  } finally {
    await screen.unmount();
  }
});

test("[CA-04] decisão do pedido aparece apenas quando o servidor confirma a alçada", async () => {
  const first = { id: uuid(91), title: "Pedido que eu criei", supplierName: "Distribuidora A", status: "submitted", createdAt: "2026-12-28T17:00:00Z", items: [] };
  const second = { id: uuid(92), title: "Pedido de outra pessoa", supplierName: "Distribuidora B", status: "submitted", createdAt: "2026-12-28T17:00:00Z", items: [] };
  const screen = await mount(PurchaseOrdersPage, {
    url: "/fleet/purchase-orders",
    permissions: ["screen:fleet.purchase-orders", "purchase_orders:read", "purchase_orders:approve"],
    respond: (call) => {
      if (call.path === "/purchase-orders") return json(200, { items: [first, second] });
      if (call.path === `/purchase-orders/${first.id}`) return json(200, { data: { ...first, canDecide: false } });
      if (call.path === `/purchase-orders/${second.id}`) return json(200, { data: { ...second, canDecide: true } });
      if (call.path === `/purchase-orders/${second.id}/reject`) return json(200, { data: { ...second, status: "rejected" } });
      return undefined;
    },
  });
  try {
    await press(rows(screen.container).find((row) => row.getAttribute("data-row-key") === first.id));
    assert.equal(Boolean(button(screen.container, "Aprovar")), false, "quem criou o pedido não vê a ação de aprovar");
    assert.equal(Boolean(button(screen.container, "Rejeitar")), false, "quem criou o pedido não vê a ação de rejeitar");
    await press(rows(screen.container).find((row) => row.getAttribute("data-row-key") === second.id));
    await press(button(screen.container, "Rejeitar"));
    await change(byId(dialog(screen.container)!, "purchase-order-rejection-reason"), { value: "Peça incompatível" });
    await submit(dialog(screen.container)!);
    const decision = calls.find((call) => call.method === "POST");
    assert.equal(decision?.path, `/purchase-orders/${second.id}/reject`);
    assert.equal(decision?.body.reason, "Peça incompatível");
  } finally {
    await screen.unmount();
  }
});

test("[CA-05] decisão do pedido aparece para cancelar estados elegíveis e a cotação pode ser anulada", async () => {
  const order = { id: uuid(101), title: "Pedido aprovado", supplierName: "Distribuidora A", status: "approved", createdAt: "2026-12-28T17:00:00Z", items: [] };
  const quote = { id: uuid(102), title: "Cotação aprovada", supplierName: "Distribuidora A", status: "approved", total: "30.00", items: [] };
  const screen = await mount(PurchaseOrdersPage, {
    url: "/fleet/purchase-orders",
    permissions: ["screen:fleet.purchase-orders", "purchase_orders:read", "purchase_orders:update", "purchase_quotes:read", "screen:fleet.purchase-quotes", "purchase_quotes:create"],
    respond: (call) => {
      if (call.path === "/purchase-orders") return json(200, { items: [order] });
      if (call.path === "/purchase-quotes") return json(200, { items: [quote] });
      if (call.path === `/purchase-orders/${order.id}`) {
        if (call.method === "PATCH") order.status = call.body.status;
        return json(200, { data: order });
      }
      if (call.path === `/purchase-quotes/${quote.id}`) {
        if (call.method === "PATCH") quote.status = call.body.status;
        return json(200, { data: quote });
      }
      return undefined;
    },
  });
  try {
    await press(rows(screen.container)[0]);
    await press(button(screen.container, "Cancelar pedido"));
    await press(button(dialog(screen.container)!, "Confirmar cancelamento"));
    assert.match(plain(screen.container), /Cancelado/);
    await press(button(screen.container, "Cotações"));
    await press(rows(screen.container)[0]);
    await press(button(screen.container, "Anular cotação"));
    await press(button(dialog(screen.container)!, "Confirmar anulação"));
    assert.match(plain(screen.container), /Anulada/);
    assert.deepEqual(calls.filter((call) => call.method === "PATCH").map(({ path, body }) => ({ path, body })), [
      { path: `/purchase-orders/${order.id}`, body: { status: "canceled" } },
      { path: `/purchase-quotes/${quote.id}`, body: { status: "void" } },
    ]);
  } finally {
    await screen.unmount();
  }
});
