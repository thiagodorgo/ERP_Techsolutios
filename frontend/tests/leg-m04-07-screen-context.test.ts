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
    assert.equal(marker?.getAttribute("data-aparencia"), "C");
    assert.equal(calls.some((call) => call.path.startsWith("/financial-entries")), false);
    const sides = new Set(readTitles().map((call) => call.query.get("direction")));
    assert.deepEqual([...sides], ["receivable"]);
    assert.equal(calls.some((call) => call.path === "/financial-summary"), false);
  } finally {
    await page.unmount();
  }
});
