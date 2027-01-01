import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";
import * as blocks from "../src/modules/patios/cash/components/CaixaBlocos";

test("D01-T-UI-01 Caixa e Cotações aparecem para Financeiro; Compras para Estoque", () => {
  const keys = ["charging:settle", "screen:impound_settlement", "screen:patios.cash", "purchase_quotes:read", "screen:fleet.purchase-quotes", "purchase_orders:read", "screen:fleet.purchase-orders"];
  const paths = ["/fleet/purchase-quotes", "/fleet/purchase-orders"];
  const session = { permissions: keys, backendRoles: ["finance"], menu: {
    items: paths.map(path => ({ path, status: "implemented" })), governedPaths: paths, enabledModules: ["vehicles"] } };
  const finance = buildSidebarNav(["finance"], new Set(), null, [], session as never).flatMap((group) => group.items.map((item) => item.path));
  assert.ok(finance.includes("/patios/caixa"));
  assert.ok(finance.includes("/fleet/purchase-quotes"));
  const inventory = buildSidebarNav(["inventory"], new Set(), null, [], session as never).flatMap((group) => group.items.map((item) => item.path));
  assert.ok(inventory.includes("/fleet/purchase-orders"));
  assert.ok(inventory.includes("/fleet/purchase-quotes"));
  const hidden = computeHiddenNavPaths([], ["/patios/caixa", "/fleet/purchase-quotes"], [], ["legacy_yard_operator"]);
  const denied = buildSidebarNav(["finance"], hidden, null, [], { permissions: [], backendRoles: ["legacy_yard_operator"], menu: {items:[],governedPaths:[],enabledModules:[]} } as never).flatMap((group) => group.items.map((item) => item.path));
  assert.equal(denied.includes("/patios/caixa"), false);
  assert.equal(denied.includes("/fleet/purchase-quotes"), false);
  for (const partial of [["purchase_quotes:read"], ["screen:fleet.purchase-quotes"]]) {
    const paths = buildSidebarNav(["finance"], new Set(), null, [], { permissions: partial, backendRoles: ["finance"], menu: { items: [{path:"/fleet/purchase-quotes",status:"implemented"}], governedPaths:["/fleet/purchase-quotes"],enabledModules:["vehicles"] } } as never).flatMap((group) => group.items.map((item) => item.path));
    assert.equal(paths.includes("/fleet/purchase-quotes"), false, "cada chave sozinha não expõe a entrada");
  }
});

test("D01-T-UI-02 resumo apresenta por pessoa os subtotais recebidos do servidor", () => {
  const component = (blocks as unknown as { ResumoPorPessoa?: (props: { people: unknown }) => ReturnType<typeof createElement> }).ResumoPorPessoa;
  assert.equal(typeof component, "function");
  const html = renderToStaticMarkup(createElement(component!, { people: [{ userId: "a", name: "Pessoa do caixa", received: "6.00", byMethod: { pix: "1.00", card: "2.00", cash: "3.00", transfer: "0.00", boleto: "0.00", counter_received: "0.00" } }] }));
  assert.match(html, /Recebimentos por pessoa/);
  assert.match(html, /Pessoa do caixa/);
  assert.match(html, /Pix/);
  assert.match(html, /Cartão/);
  assert.match(html, /Dinheiro/);
  assert.match(html, /6,00/);
  assert.ok(html.indexOf("Pix") < html.indexOf("Dinheiro"));
});
