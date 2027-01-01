import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StepBridge } from "../src/components/charts/StepBridge";
import { financialResultBridgeSteps } from "../src/modules/finance/reports/FinancialResultPage";
import { buildFinancialResult } from "../../src/modules/reports/report.financial-result";

// Exercita o relatório real: créditos de um centavo junto a receita acima de 2^53 centavos.
test("C01-SINAL créditos pequenos conservam adição e resultado negativo conserva sinal na ponte", () => {
  const result = buildFinancialResult(
    { tenantId: "org", yardIds: new Set(["yard"]), competence: "2026-12", currency: "BRL" },
    [
      { key: "revenue", kind: "daily" as const, cents: 9007199254740993n },
      { key: "variable-credit", kind: "cost" as const, cents: -1n, classificationKey: "variable" },
      { key: "fixed-credit", kind: "cost" as const, cents: -1n, classificationKey: "fixed" },
    ].map((effect) => ({ ...effect, tenantId: "org", yardId: "yard", competence: "2026-12", currency: "BRL", source: "live" as const })),
    { classifyCost: (key) => key === "fixed" ? { kind: "fixed", code: "refund", label: "Crédito fixo" } : { kind: "variable" }, isAuctionReceived: () => false },
  );
  assert.equal(result.totals.variableCosts, "-0.01");
  assert.equal(result.totals.fixedCosts, "-0.01");
  const steps = financialResultBridgeSteps(result);
  const html = renderToStaticMarkup(<StepBridge steps={steps} ariaLabel="Resultado" />).replaceAll("\u00a0", " ");
  assert.deepEqual(html.match(/[+−]R\$ 0,01/g), ["+R$ 0,01", "+R$ 0,01"], "créditos devem aparecer como duas adições");
  for (const key of ["variable_cost", "fixed_cost"]) {
    const step = steps.find((item) => item.key === key)!;
    assert.ok(step.value! < 0, `${key}: desenho ${step.value} deve conservar o sinal de -0.01`);
  }
  const tinyLoss = { ...result, totals: { ...result.totals, netResult: "-0.01" } };
  assert.ok(financialResultBridgeSteps(tinyLoss).at(-1)!.value! < 0, "prejuízo pequeno não recebe geometria de resultado zero/positivo");
});

// Usa o elemento real de /finance, retirando apenas a página lazy para medir a guarda externa.
const { mount, plain } = await import("./helpers/finance-live");
const { App } = await import("../src/App");
function financeRoute(node: React.ReactNode): React.ReactElement<{ children?: React.ReactNode }> | undefined {
  for (const child of React.Children.toArray(node)) {
    if (!React.isValidElement(child)) continue;
    const props = child.props as { path?: string; element?: React.ReactElement; children?: React.ReactNode };
    if (props.path === "/finance") return props.element;
    const found = financeRoute(props.children);
    if (found) return found;
  }
}
const route = financeRoute(App());
assert.ok(route, "rota Financeiro deve existir");
const GuardedResult = () => React.cloneElement(route, {}, <h1>Resultado autorizado</h1>);

test("C01-ROTA Resultado é alcançável com apenas as duas permissões do servidor", async () => {
  for (const tab of ["resultado", "res"]) {
    const screen = await mount(GuardedResult, { url: `/finance?aba=${tab}`, permissions: ["reports:read", "reports:money:read"] });
    try { assert.match(plain(screen.container), /Resultado autorizado/); }
    finally { await screen.unmount(); }
  }
});

test("C01-ROTA par de relatórios não concede dashboard e chaves isoladas não concedem Resultado", async () => {
  for (const [url, permissions] of [
    ["/finance", ["reports:read", "reports:money:read"]],
    ["/finance?aba=resultado", ["reports:read"]],
    ["/finance?aba=res", ["reports:money:read"]],
  ] as const) {
    const screen = await mount(GuardedResult, { url, permissions: [...permissions] });
    try { assert.doesNotMatch(plain(screen.container), /Resultado autorizado/); assert.match(plain(screen.container), /Acesso não autorizado/); }
    finally { await screen.unmount(); }
  }
});
