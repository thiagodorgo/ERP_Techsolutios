import assert from "node:assert/strict";
import test from "node:test";

import { SUMMARY, button, calls, json, mount, plain, press, type Call } from "./helpers/finance-live";

// B-FROTA-INTERLIGADA f2 — cartão "Frota" no Financeiro: o total vem somado do servidor e o clique filtra as contas a
// pagar por essa origem. Sem o bloco no resumo, o cartão não aparece.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");

const withFleet = (call: Call) =>
  call.path === "/financial-summary" ? json(200, { data: { ...SUMMARY, fleet: { competencia: "2026-12", monthAmount: 900, openAmount: 1234.5 } } }) : undefined;

for (const appearance of ["A", "B", "C"] as const) {
  test(`aparência ${appearance}: o cartão filtra contas a pagar pela origem Frota`, async () => {
    const screen = await mount(FinanceiroPage, { url: "/finance", respond: withFleet, appearance });
    const card = button(screen.container, /Frota/);
    assert.ok(card, "cartão Frota");
    assert.match(plain(card), /R\$ 1\.234,50/);
    await press(card);
    const filtered = calls.filter((call) => call.path === "/financial-titles" && call.query.get("source_group") === "fleet");
    assert.ok(filtered.length > 0);
    assert.ok(filtered.every((call) => call.query.get("direction") === "payable"));
    assert.match(plain(screen.container), /Contas da Frota/);
    await screen.unmount();
  });
}

test("sem o bloco da Frota no resumo, não há cartão", async () => {
  const screen = await mount(FinanceiroPage, { url: "/finance" });
  assert.equal(button(screen.container, /Frota/) ?? null, null);
  await screen.unmount();
});
