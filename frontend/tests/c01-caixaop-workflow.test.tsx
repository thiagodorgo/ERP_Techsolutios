import assert from "node:assert/strict";
import test from "node:test";
import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";
import { button, calls, dialog, json, mount, press, uuid } from "./helpers/finance-live";
import { byId, change, submit } from "./helpers/fill";
const { PurchaseOrdersPage } = await import("../src/modules/fleet/purchasing/pages/PurchaseOrdersPage");
const { PurchaseQuotesPage } = await import("../src/modules/fleet/purchasing/pages/PurchaseQuotesPage");
for (const kind of ["quote", "order"] as const) {
  test(`C01-T4 estoque padrão cria ${kind === "quote" ? "cotação" : "pedido"} pela tela real`, async () => {
    const path = kind === "quote" ? "/purchase-quotes" : "/purchase-orders";
    const supplier = { id: uuid(201), name: "Fornecedor de teste", active: true, isActive: true };
    const yard = { id: uuid(202), name: "Pátio de teste", address: "Endereço", active: true, isActive: true };
    const screen = await mount(kind === "quote" ? PurchaseQuotesPage : PurchaseOrdersPage, {
      url: `/fleet/${kind === "quote" ? "purchase-quotes" : "purchase-orders"}`,
      permissions: [...ROLE_PERMISSIONS.inventory],
      respond: (call) => {
        if (call.path === "/suppliers") return json(200, { items: [supplier] });
        if (call.path === "/yards") return json(200, { items: [yard] });
        if (call.path === path && call.method === "POST") return json(201, { data: { id: uuid(203), ...call.body, status: "draft" } });
        if (call.path === "/purchase-orders" || call.path === "/purchase-quotes") return json(200, { items: [] });
        return undefined;
      },
    });
    try {
      const create = button(screen.container, kind === "quote" ? "Nova cotação" : "Novo pedido");
      assert.ok(create, "o perfil padrão precisa alcançar a criação que lhe foi concedida");
      await press(create);
      const form = dialog(screen.container);
      assert.ok(form);
      await change(byId(form, "purchase-draft-title"), { value: "Material de reposição" });
      await change(byId(form, "purchase-draft-supplier"), { value: supplier.id });
      if (kind === "order") await change(byId(form, "purchase-draft-yard"), { value: yard.id });
      await change(byId(form, "purchase-draft-description-0"), { value: "Filtro" });
      await change(byId(form, "purchase-draft-quantity-0"), { value: "2" });
      await change(byId(form, "purchase-draft-value-0"), { value: "1,25" });
      await submit(form);
      const write = calls.find((call) => call.method === "POST" && call.path === path);
      assert.ok(write, "a operação deve chegar ao serviço HTTP");
      assert.equal(write.body.supplierId, supplier.id);
      if (kind === "order") assert.equal(write.body.yardId, yard.id);
      assert.equal(write.body.items[0].unitValue, "1.25");
    } finally { await screen.unmount(); }
  });
}
