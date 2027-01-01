import assert from "node:assert/strict";
import test from "node:test";

import { button, FINANCE, mount } from "./helpers/finance-live";
import { elements, text } from "./helpers/mini-dom";

const React = await import("react");
const { Outlet, Route, Routes } = await import("react-router-dom");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");

const path = "/relatorios/financeiro";
const permissions = FINANCE;

test("erelatb: os atalhos operacionais ficam recolhidos nas ações do cabeçalho", async () => {
  const view = await mount(FinanceiroPage, { url: "/finance?aba=rec", permissions, appearance: "A" });
  try {
    const groups = elements(view.container, (node) => node.getAttribute("aria-label") === "Atalhos do Financeiro");
    assert.equal(groups.length, 1);
    const headers = elements(view.container, (node) => node.localName === "header");
    const headerMenus = headers.flatMap((header) => elements(header, (node) => node.localName === "details"));
    const menu = headerMenus.find((details) => elements(details, (node) => node === groups[0]).length === 1);
    assert.ok(menu, "os atalhos devem estar dentro de um menu nas ações do cabeçalho");
    assert.equal(menu.getAttribute("open"), null);
    const destinations = elements(menu, (node) => node.localName === "a").map((link) => text(link));
    assert.deepEqual(destinations, ["Recebidos", "Pagos", "Contas", "Cartões da frota", "Fluxo projetado", "Resultado"]);
  } finally {
    await view.unmount();
  }
});

test("T-24: o Financeiro oculta o atalho que a guarda do menu recusaria", async () => {
  for (const allowed of [false, true]) {
    const menu = { governedPaths: [path], enabledModules: ["finance"], items: allowed ? [{ path, status: "implemented" }] : [] };
    const context = { reportSession: { permissions, menu }, navigationLoading: false };
    const screen = () => (
      <Routes>
        <Route element={<Outlet context={context} />}>
          <Route path="/finance" element={<FinanceiroPage />} />
        </Route>
      </Routes>
    );
    const view = await mount(screen, { url: "/finance?aba=rec", permissions });
    try {
      assert.equal(Boolean(button(view.container, "Relatório e exportação")), allowed);
    } finally {
      await view.unmount();
    }
  }
});
