import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { all, button, calls, details, field, FINANCE, json, key, link, mount, plain, press, refuse, release, row, type, uuid } from "./helpers/finance-live";

const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { FinancialResultPrint, financialResultBridgeSteps } = await import("../src/modules/finance/reports/FinancialResultPage");
const { adaptFinancialResult, financialResultAmount } = await import("../src/modules/finance/reports/financial-result.service");

const URL = "/finance?aba=resultado&competencia=2026-12";
const codes = ["revenue.removal", "revenue.daily", "revenue.auction", "variable_costs.total", "gross_result", "fixed_costs.by_class.rent", "fixed_costs.total", "net_result"];
const labels = ["Remoção", "Diárias", "Leilão", "Custos variáveis", "Lucro bruto", "Aluguel", "Custos fixos", "Lucro líquido"];
const groups = ["revenue", "revenue", "revenue", "variable_cost", "gross_result", "fixed_cost", "fixed_cost", "net_result"];
const payload = (overrides: Record<string, unknown> = {}) => ({
  competence: "2026-12", currency: "BRL", status: "complete",
  rows: codes.map((code, index) => ({ code, label: labels[index], group: groups[index], amount: index === 7 ? "90071992547410.01" : "0.10" })),
  totals: { revenue: "0.30", variableCosts: "0.10", grossResult: "0.20", fixedCosts: "0.10", netResult: "90071992547410.01" },
  close: { status: "open", expectedNet: null, reportNet: "90071992547410.01", difference: null, matches: null },
  held: { count: 0, amount: "0.00" }, lineage: { liveRows: 3, historicalRows: 2, reportVersion: "financial_result@1" },
  ...overrides,
});
const asked = () => calls.filter((call) => call.path === "/reports/financial-result");

test("T-D04/T-D07 Resultado usa a rota real, mantém competência e decimal exato do servidor", async () => {
  const screen = await mount(FinanceiroPage, { url: URL, respond: (call) => call.path === "/reports/financial-result" ? json(200, { data: payload({ competence: call.query.get("competencia") }) }) : undefined });
  try {
    assert.equal(asked().length, 1);
    assert.equal(asked()[0].query.get("competencia"), "2026-12");
    assert.match(plain(screen.container), /R\$ 90\.071\.992\.547\.410,01/);
    await type(field(screen.container, "Competência"), "2026-11");
    assert.equal(asked().at(-1)?.query.get("competencia"), "2026-11");
    assert.equal(link(screen.container, "Ir ao Financeiro")?.getAttribute("href"), "/finance");
    assert.equal(button(screen.container, "Imprimir"), undefined, "impressão oculta sem exportação");
  } finally { await screen.unmount(); }
});

test("T-D05 indisponível, sem acesso e vazio são estados diferentes", async () => {
  for (const [status, expected] of [[503, /Resultado indisponível/], [403, /Acesso não permitido/]] as const) {
    const screen = await mount(FinanceiroPage, { url: URL, respond: (call) => call.path === "/reports/financial-result" ? refuse(status, "blocked") : undefined });
    try {
      assert.match(plain(screen.container), expected);
      assert.doesNotMatch(plain(screen.container), /Sem movimento|R\$ 0,00|corpo cru do servidor/);
    } finally { await screen.unmount(); }
  }
  const empty = payload({ rows: payload().rows.map((row) => ({ ...row, amount: "0.00" })), totals: { revenue: "0.00", variableCosts: "0.00", grossResult: "0.00", fixedCosts: "0.00", netResult: "0.00" }, close: { status: "open", expectedNet: null, reportNet: "0.00", difference: null, matches: null }, lineage: { liveRows: 0, historicalRows: 0, reportVersion: "financial_result@1" } });
  const screen = await mount(FinanceiroPage, { url: URL, respond: (call) => call.path === "/reports/financial-result" ? json(200, { data: empty }) : undefined });
  try { assert.match(plain(screen.container), /Sem movimento/); } finally { await screen.unmount(); }
});

test("T-D10 sem qualquer das duas permissões não pede Resultado nem mostra atalho", async () => {
  for (const missing of ["reports:read", "reports:money:read"]) {
    const permissions = FINANCE.filter((key) => key !== missing);
    const screen = await mount(FinanceiroPage, { url: URL, permissions });
    try { assert.match(plain(screen.container), /Acesso não permitido/); assert.equal(asked().length, 0); }
    finally { await screen.unmount(); }
    const home = await mount(FinanceiroPage, { url: "/finance", permissions });
    try { assert.equal(link(home.container, "Resultado"), undefined); } finally { await home.unmount(); }
  }
  const home = await mount(FinanceiroPage, { url: "/finance" });
  try { assert.equal(link(home.container, "Resultado")?.getAttribute("href"), "/finance?aba=resultado"); }
  finally { await home.unmount(); }
});

test("T-D05 descarta resposta atrasada ao trocar a competência e conserva loading", async () => {
  let finish: (value: Response) => void = () => undefined;
  const screen = await mount(FinanceiroPage, { url: URL, respond: (call) => {
    if (call.path !== "/reports/financial-result") return;
    return call.query.get("competencia") === "2026-12" ? new Promise<Response>((resolve) => { finish = resolve; }) : json(200, { data: payload({ competence: "2026-11" }) });
  } });
  try {
    assert.match(plain(screen.container), /Carregando Resultado/);
    await type(field(screen.container, "Competência"), "2026-11");
    await release(() => finish(json(200, { data: payload({ rows: payload().rows.map((row) => ({ ...row, label: "ATRASADO" })) }) })));
    assert.doesNotMatch(plain(screen.container), /ATRASADO/);
    assert.match(plain(screen.container), /Lucro líquido/);
  } finally { await screen.unmount(); }
});

test("T-D05/T-D09 atualização falha conserva valores com aviso, e o teclado abre um único detalhe", async () => {
  let fail = false;
  const screen = await mount(FinanceiroPage, { url: URL, permissions: [...FINANCE, "reports:export"], respond: (call) => call.path === "/reports/financial-result" ? fail ? refuse(503, "blocked") : json(200, { data: payload() }) : undefined });
  try {
    assert.ok(button(screen.container, "Imprimir"));
    await key(row(screen.container, "revenue.removal"), "Enter");
    assert.equal(details(screen.container).length, 1);
    assert.match(plain(details(screen.container)[0]), /Receita da origem indicada/);
    await key(row(screen.container, "net_result"), " ");
    assert.equal(details(screen.container).length, 1);
    assert.match(plain(details(screen.container)[0]), /Receitas menos custos variáveis e custos fixos/);
    fail = true;
    await press(button(screen.container, "Atualizar"));
    assert.match(plain(screen.container), /Dados desatualizados/);
    assert.match(plain(screen.container), /90\.071\.992\.547\.410,01/);
    assert.equal(button(screen.container, "Imprimir"), undefined);
  } finally { await screen.unmount(); }
});

test("T-D07 envia pátio e filial do endereço, mostra nomes e permite remover o recorte", async () => {
  const yardId = uuid(7), branchId = uuid(8);
  const screen = await mount(FinanceiroPage, { url: `${URL}&yard_id=${yardId}&branch_id=${branchId}`, respond: (call) => {
    if (call.path === "/reports/financial-result") return json(200, { data: payload() });
    if (call.path === "/reports/scopes") return json(200, { data: { yards: [{ id: yardId, label: "Pátio Central" }], branches: [{ id: branchId, label: "Filial Central" }] } });
  } });
  try {
    assert.equal(asked()[0]?.query.get("yard_id"), yardId);
    assert.equal(asked()[0]?.query.get("branch_id"), branchId);
    assert.match(plain(screen.container), /Pátio: Pátio Central/);
    assert.match(plain(screen.container), /Filial: Filial Central/);
    await press(button(screen.container, "Remover filtro"));
    assert.equal(asked().at(-1)?.query.has("yard_id"), false);
    assert.equal(asked().at(-1)?.query.has("branch_id"), false);
  } finally { await screen.unmount(); }
});

test("T-D06 impressão conserva todas as linhas e a ordem sem somar dinheiro", () => {
  const data = adaptFinancialResult(payload());
  const html = renderToString(<FinancialResultPrint data={data} organizationName="Organização de Teste" filtered={false} />);
  for (let index = 1; index < labels.length; index++) assert.ok(html.indexOf(labels[index - 1]) < html.indexOf(labels[index]));
  assert.match(html, /Organização de Teste/);
  assert.match(html, /90\.071\.992\.547\.410,01/);
  assert.equal(financialResultAmount("-90071992547410.01", "BRL").replace(/\u00a0/g, " "), "-R$ 90.071.992.547.410,01");
  const original = payload();
  const expanded = [...original.rows.slice(0, 5), ...Array.from({ length: 45 }, (_, index) => ({ code: `fixed_costs.by_class.cost_${index}`, group: "fixed_cost", label: `Custo conferido ${index}`, amount: "0.01" })), ...original.rows.slice(-2)];
  const full = renderToString(<FinancialResultPrint data={adaptFinancialResult(payload({ rows: expanded }))} organizationName="Organização de Teste" filtered={false} />);
  assert.equal([...full.matchAll(/<tr>/g)].length, expanded.length + 1, "a folha não fica limitada à página de 20 linhas da tela");
  assert.match(full, /Custo conferido 44/);
});

test("T-D04 parsing recusa resposta monetária inválida ou completa com pendência", () => {
  for (const value of [payload({ totals: { ...payload().totals, revenue: 0.3 } }), payload({ held: { count: 1, amount: "0.01" } }), payload({ close: { status: "closed", expectedNet: "1.00", reportNet: "0.99", difference: "-0.01", matches: true } })]) {
    assert.throws(() => adaptFinancialResult(value), /financial_result_invalid_response/);
  }
  const data = adaptFinancialResult({ ...payload(), tenant_id: "secret", metadata: "secret" });
  assert.equal(JSON.stringify(data).includes("secret"), false);
});

test("T-D02 ponte preserva os textos do servidor, e seleciona o grupo por teclado", async () => {
  const steps = financialResultBridgeSteps(adaptFinancialResult(payload()));
  assert.deepEqual(steps.map(({ key }) => key), ["revenue", "variable_cost", "gross_result", "fixed_cost", "net_result"]);
  assert.equal(steps.at(-1)?.displayValue.replace(/\u00a0/g, " "), "R$ 90.071.992.547.410,01");
  assert.ok(steps.every(({ value }) => value !== null && Number.isSafeInteger(value) && Math.abs(value) <= 10_000));
  const screen = await mount(FinanceiroPage, { url: URL, respond: (call) => call.path === "/reports/financial-result" ? json(200, { data: payload() }) : undefined });
  try {
    const step = all(screen.container, "g").find((element) => element.getAttribute("data-alvo") === "fixed_cost");
    await key(step, "Enter");
    assert.ok(row(screen.container, "fixed_costs.by_class.rent"));
    assert.equal(row(screen.container, "revenue.removal"), undefined);
    await press(button(screen.container, "Mostrar todas as linhas"));
    assert.ok(row(screen.container, "revenue.removal"));
  } finally { await screen.unmount(); }
});
