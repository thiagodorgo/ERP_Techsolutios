import assert from "node:assert/strict";
import test from "node:test";

import { button, FINANCE, mount } from "./helpers/finance-live";

const React = await import("react");
const { Outlet, Route, Routes } = await import("react-router-dom");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");

const path = "/relatorios/financeiro";
const permissions = [...FINANCE, "reports:read", "reports:money:read"];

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
      assert.equal(Boolean(button(view.container, /Relatório e exportação/)), allowed);
    } finally {
      await view.unmount();
    }
  }
});
