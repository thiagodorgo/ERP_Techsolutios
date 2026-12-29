import assert from "node:assert/strict";
import test from "node:test";

import { elements } from "./helpers/mini-dom";
import { calls, mount } from "./helpers/finance-live";

const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");

const readTitles = () => calls.filter((call) => call.method === "GET" && call.path === "/financial-titles");

test("T-07A-04: 07a cliente envia o contexto explícito em chamada concorrente", async () => {
  const page = await mount(FinanceiroPage, {
    url: "/finance?aba=rec",
    backendRoles: ["legacy_finance"],
    permissions: ["financial_titles:read", "screen:finance.receivables", "screen:finance.payables"],
  });
  try {
    const requests = readTitles().map((call) => [call.query.get("direction"), call.screenPath]);
    assert.ok(requests.some(([side, path]) => side === "receivable" && path === "/finance?aba=rec"));
    assert.ok(requests.some(([side, path]) => side === "payable" && path === "/finance?aba=pag"));
  } finally {
    await page.unmount();
  }
});

test("T-07A-05: 07a não busca aba sem tela e ação", async () => {
  const page = await mount(FinanceiroPage, {
    url: "/finance?aba=rec",
    backendRoles: ["legacy_finance"],
    permissions: ["financial_titles:read", "screen:finance.receivables"],
    appearance: "C",
  });
  try {
    const marker = elements(page.container, (el) => el.hasAttribute("data-aparencia"))[0];
    assert.equal(marker?.getAttribute("data-aparencia"), "A");
    assert.equal(calls.some((call) => call.path.startsWith("/financial-entries")), false);
    const sides = new Set(readTitles().map((call) => call.query.get("direction")));
    assert.deepEqual([...sides], ["receivable"]);
    assert.equal(calls.some((call) => call.path === "/financial-summary"), false);
  } finally {
    await page.unmount();
  }
});

test("T-07A-02: a rota e os atalhos exigem tela e ação de cada subtela financeira", async () => {
  const reads = ["financial_accounts:read", "financial_entries:read", "legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"];
  const routes = [
    ["contas", "screen:finance.accounts", "financial_accounts:read"],
    ["extrato", "screen:finance.statement", "financial_entries:read"],
    ["conc", "screen:finance.reconciliation", "financial_entries:read"],
    ["arquivo", "screen:finance.archive", "legacy_archive:read_financial"],
  ] as const;
  const permissions = [...reads, ...routes.map(([, screen]) => screen)];
  for (const [tab, screen, action] of routes) {
    for (const omitted of [screen, action, null]) {
      const page = await mount(FinanceiroPage, {
        url: `/finance?aba=${tab}`,
        permissions: permissions.filter((key) => key !== omitted),
      });
      try {
        const forbidden = elements(page.container, (element) => element.getAttribute("data-state") === "forbidden");
        assert.equal(forbidden.length > 0, Boolean(omitted), `${tab}: ${omitted ?? "completo"}`);
        if (omitted) {
          assert.equal(calls.some((call) => /^\/(financial-accounts|financial-entries|legacy-archive)/.test(call.path)), false, tab);
        }
      } finally {
        await page.unmount();
      }
    }
  }

  const home = await mount(FinanceiroPage, { url: "/finance", permissions: reads });
  try {
    assert.equal(calls.some((call) => call.query.has("reconciled")), false, "sem preload da conciliação");
    const entries = elements(home.container, (element) => element.tagName === "A" || element.getAttribute("role") === "tab");
    for (const label of ["Contas", "Contas e extrato", "Conciliação", "Financeiro antigo"]) {
      assert.equal(entries.some((element) => element.textContent === label), false, label);
    }
  } finally {
    await home.unmount();
  }
});
