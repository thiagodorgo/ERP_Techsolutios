import assert from "node:assert/strict";
import test from "node:test";

import { all, button, calls, details, dom, field, FINANCE, json, key, link, mount, plain, press, refuse, release, row, rows, settle, type, uuid, type Call, type Respond } from "./helpers/finance-live";

// B-LEG-M04-07 (07f) — Fluxo de caixa projetado, pela página do Financeiro, com os serviços reais.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { saoPauloDay } = await import("../src/lib/sao-paulo-day");

const URL_TAB = "/finance?aba=projecao";
const YARD = uuid(31);
const plus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = saoPauloDay(new Date().toISOString())!;
const br = (day: string) => day.split("-").reverse().join("/");
const zero = { confirmedIn: "0.00", confirmedOut: "0.00", forecastIn: "0.00", forecastOut: "0.00" };

/** Totais e saldos de propósito diferentes da soma das linhas: a tela só pode mostrar o que o servidor mandou. */
const projection = (from: string, to: string, over: Record<string, unknown> = {}) => {
  const days = [];
  for (let day = from; day <= to; day = plus(day, 1)) days.push({ date: day, ...zero, confirmedBalance: null, projectedBalance: "1000.00" });
  Object.assign(days[0], { confirmedIn: "12.34", projectedBalance: "1000.10" });
  if (days[2]) Object.assign(days[2], { forecastIn: "250.00", projectedBalance: "1250.10" });
  if (days[4]) Object.assign(days[4], { forecastOut: "2000.55", projectedBalance: "-750.45" });
  Object.assign(days[days.length - 1], { projectedBalance: "-321.09" });
  return { data: { period: { from, to, timezone: "America/Sao_Paulo" }, currency: "BRL", consolidated: true, openingConfirmedBalance: "987.76", totals: { confirmedIn: "12.34", confirmedOut: "0.00", forecastIn: "777.77", forecastOut: "8888.88" }, overdueOpen: { receivable: "55.50", payable: "0.00", count: 1 }, days, ...over } };
};
const items = (over: Record<string, unknown>[] = [], total = over.length) => ({ data: { items: over.map((item, i) => ({ source: "title", sourceId: uuid(41 + i), date: TODAY, direction: "in", kind: "forecast", amount: "250.00", currency: "BRL", description: "NF 0009", partyName: "Cliente Alfa", ...item })), total, totalAmount: "0.00", limit: 20, offset: 0 } });
const scopes = { data: { organizationWide: true, branches: [], yards: [{ id: YARD, label: "Pátio Norte", kind: "PATIO" }], authorities: [] } };
const server = (over: { series?: (call: Call) => Response | Promise<Response>; items?: (call: Call) => Response } = {}): Respond => (call) => {
  if (call.path === "/reports/scopes") return json(200, scopes);
  if (call.path === "/reports/cash-flow-projection") return over.series?.(call) ?? json(200, projection(call.query.get("from")!, call.query.get("to")!));
  if (call.path === "/reports/cash-flow-projection/items") return over.items?.(call) ?? json(200, items([{}]));
  return null;
};
const series = () => calls.filter((call) => call.path === "/reports/cash-flow-projection");
const kpi = (container: Parameters<typeof plain>[0], label: RegExp) => button(container, label);

test("07f fluxo projetado reproduz dias e saldo do contrato", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, respond: server() });
  assert.deepEqual([series()[0].query.get("from"), series()[0].query.get("to")], [TODAY, plus(TODAY, 29)]);
  assert.equal(calls.some((call) => call.path === "/financial-summary"), false, "não carrega a página do Financeiro");
  assert.equal(rows(container).length, 30);
  assert.deepEqual(all(container, "th").map((header) => plain(header).trim()), ["DIA", "JÁ ENTROU", "JÁ SAIU", "A RECEBER", "A PAGAR", "SALDO PROJETADO", ""]);
  assert.match(plain(row(container, TODAY)!), /Hoje.*R\$ 12,34.*R\$ 1\.000,10/);
  assert.match(plain(row(container, plus(TODAY, 2))!), /R\$ 250,00.*R\$ 1\.250,10/);
  assert.match(plain(row(container, plus(TODAY, 4))!), /R\$ 2\.000,55.*-R\$ 750,45/);
  assert.ok(kpi(container, /^Saldo confirmado hoje: R\$ 987,76/));
  assert.ok(kpi(container, /^A receber no período: R\$ 777,77/));
  assert.ok(kpi(container, /^A pagar no período: R\$ 8\.888,88/));
  assert.ok(kpi(container, /^Saldo projetado no fim do período: -R\$ 321,09/));
  assert.match(plain(container), /Vencido a receber R\$ 55,50/);

  await press(kpi(container, /^A pagar no período/));
  assert.deepEqual(rows(container).map((el) => el.getAttribute("data-row-key")), [plus(TODAY, 4)]);
  assert.equal(series().length, 1, "o filtro de dias não relê o servidor");
  await press(button(container, /Mostrar todos os dias/));
  assert.equal(rows(container).length, 30);
  await press(kpi(container, /^Saldo projetado no fim/));
  assert.equal(details(container).length, 1, "o indicador do saldo final abre o último dia");
  await unmount();
});

test("07f a linha abre o que compõe o dia, um por vez, com caminho até o título", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, respond: server({ items: () => json(200, items([{}, { sourceId: uuid(42), direction: "out", partyName: null, description: "Aluguel" }, { source: "entry", sourceId: uuid(43), kind: "confirmed", partyName: null, description: "Venda no balcão" }], 23)) }) });
  const asked = () => calls.filter((call) => call.path.endsWith("/items"));
  assert.equal(asked().length, 0);
  const third = plus(TODAY, 2);
  await key(row(container, third), "Enter");
  assert.deepEqual([asked()[0].query.get("from"), asked()[0].query.get("to"), asked()[0].query.get("offset")], [third, third, "0"]);
  assert.equal(link(container, "Cliente Alfa")?.getAttribute("href"), `/finance?aba=rec&filtro=titulo:${uuid(41)}`);
  assert.equal(link(container, "Aluguel")?.getAttribute("href"), `/finance?aba=pag&filtro=titulo:${uuid(42)}`);
  assert.match(plain(details(container)[0]), /Já entrou\s*Venda no balcão/);
  assert.match(plain(details(container)[0]), /1–3 de 23/);
  await press(row(container, TODAY));
  assert.equal(details(container).length, 1);
  assert.equal(asked().at(-1)?.query.get("from"), TODAY);
  await unmount();

  const failed = await mount(FinanceiroPage, { url: URL_TAB, respond: server({ items: () => refuse(500, "internal") }) });
  await press(row(failed.container, TODAY));
  assert.match(plain(details(failed.container)[0]), /Não foi possível carregar os títulos deste dia/);
  assert.doesNotMatch(plain(details(failed.container)[0]), /Nada previsto/);
  await failed.unmount();
});

test("07f pátio e período vão ao servidor, o passado é recusado antes e a resposta atrasada é descartada", async () => {
  let release: (response: Response) => void = () => undefined;
  const respond = server({ series: (call) => (call.query.get("yard_id") ? new Promise<Response>((resolve) => { release = resolve; }) : json(200, projection(call.query.get("from")!, call.query.get("to")!))) });
  const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, respond });
  await type(field(container, "patio"), YARD);
  assert.equal(series().at(-1)?.query.get("yard_id"), YARD);
  assert.equal(rows(container).length, 0, "os números do recorte anterior saem na hora");
  assert.ok(kpi(container, /^Saldo confirmado hoje: …/));
  await press(button(container, /Limpar o pátio/));
  release(json(200, projection(TODAY, plus(TODAY, 29), { openingConfirmedBalance: "5.55" })));
  await settle();
  assert.ok(kpi(container, /^Saldo confirmado hoje: R\$ 987,76/), "a resposta atrasada do pátio não entra");

  await press(button(container, "Próximos 7 dias"));
  assert.equal(series().at(-1)?.query.get("to"), plus(TODAY, 6));
  assert.equal(rows(container).length, 7);
  const before = series().length;
  await type(field(container, "Início do período"), plus(TODAY, -1));
  assert.match(plain(container), /A projeção começa hoje ou depois/);
  await type(field(container, "Início do período"), TODAY);
  const again = series().length;
  await type(field(container, "Fim do período"), plus(TODAY, 366));
  assert.match(plain(container), /até 366 dias/);
  assert.equal(series().length, again);
  assert.ok(again <= before + 1);
  await unmount();
});

test("07f recorte parcial não inventa saldo; falha e falta de permissão não viram zero", async () => {
  const partial = (from: string, to: string) => {
    const body = projection(from, to, { consolidated: false, openingConfirmedBalance: null });
    for (const day of body.data.days) Object.assign(day, { projectedBalance: null });
    return body;
  };
  const scoped = await mount(FinanceiroPage, { url: URL_TAB, respond: server({ series: (call) => json(200, partial(call.query.get("from")!, call.query.get("to")!)) }) });
  assert.ok(kpi(scoped.container, /^Saldo confirmado hoje: Não calculado/));
  assert.ok(kpi(scoped.container, /^A receber no período: R\$ 777,77/));
  assert.match(plain(scoped.container), /o saldo não é calculado aqui/);
  await scoped.unmount();

  for (const series of [() => refuse(500, "internal"), () => json(200, { data: { days: [] } })]) {
    const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, respond: server({ series }) });
    assert.match(plain(container), /Não foi possível carregar a projeção/);
    assert.doesNotMatch(plain(container), /R\$ 0,00/);
    await unmount();
  }
  const denied = await mount(FinanceiroPage, { url: URL_TAB, respond: server({ series: () => refuse(403, "permission_required") }) });
  assert.match(plain(denied.container), /Acesso não permitido/);
  await denied.unmount();
  for (const missing of ["reports:read", "reports:money:read"]) {
    const permissions = FINANCE.filter((item) => item !== missing);
    const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, permissions, respond: server() });
    assert.match(plain(container), /Acesso não permitido/);
    assert.equal(calls.some((call) => call.path.startsWith("/reports/")), false);
    await unmount();
    const home = await mount(FinanceiroPage, { url: "/finance", permissions });
    assert.equal(link(home.container, "Fluxo projetado"), undefined);
    await home.unmount();
  }
  const home = await mount(FinanceiroPage, { url: "/finance" });
  assert.equal(link(home.container, "Fluxo projetado")?.getAttribute("href"), URL_TAB);
  assert.ok(all(home.container, "a").length > 0);
  await home.unmount();
});

test("07f imprimir leva os dias, o pátio e os totais do servidor na mesma folha", async () => {
  let printed = 0;
  Object.assign(dom.doc.body, { classList: { add: () => undefined, remove: () => undefined } });
  Object.assign(window, { print: () => (printed += 1), requestAnimationFrame: (run: () => void) => (run(), 1), cancelAnimationFrame: () => undefined });
  const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, respond: server() });
  await type(field(container, "patio"), YARD);
  await press(button(container, "Imprimir"));
  const sheet = all(dom.doc.body, "section").find((el) => el.getAttribute("aria-label") === "Folha do fluxo de caixa projetado");
  assert.ok(sheet);
  assert.equal(printed, 1);
  const printStyle = all(dom.doc.body, "style").find((style) => plain(style).includes("@page"));
  assert.ok(printStyle);
  assert.match(plain(printStyle), /@page \{ size: A4 landscape;/);
  assert.deepEqual(all(sheet, "th").map(plain), ["Dia", "Já entrou", "Já saiu", "A receber", "A pagar", "Saldo projetado"]);
  const firstDay = all(sheet, "tr")[1];
  assert.deepEqual(all(firstDay, "td").map(plain), [br(TODAY), "R$ 12,34", "R$ 0,00", "R$ 0,00", "R$ 0,00", "R$ 1.000,10"]);
  assert.match(plain(sheet), /Total do período: já entrou R\$ 12,34 · já saiu R\$ 0,00 · a receber R\$ 777,77 · a pagar R\$ 8\.888,88/);
  const text = plain(sheet);
  assert.ok(text.includes(`De ${br(TODAY)} a ${br(plus(TODAY, 29))} · Pátio: Pátio Norte`));
  assert.match(text, /Organização de Teste.*Saldo confirmado hoje: R\$ 987,76.*R\$ 1\.250,10.*a receber R\$ 777,77 · a pagar R\$ 8\.888,88.*Vencidos em aberto.*R\$ 55,50/);
  assert.equal(all(sheet, "tr").length, 31);
  await unmount();

  const failed = await mount(FinanceiroPage, { url: URL_TAB, respond: server({ series: () => refuse(500, "internal") }) });
  assert.equal(button(failed.container, "Imprimir")?.hasAttribute("disabled"), true);
  await failed.unmount();
});

test("07f trocar pátio, período ou dias descarta a folha pedida e trava Imprimir até a leitura nova terminar", async () => {
  // O quadro da impressão fica pendente, como no navegador: só roda se ninguém o cancelar antes.
  const frames = new Map<number, () => void>();
  let last = 0;
  let printed = 0;
  Object.assign(dom.doc.body, { classList: { add: () => undefined, remove: () => undefined } });
  Object.assign(window, { print: () => (printed += 1), requestAnimationFrame: (run: () => void) => (frames.set(++last, run), last), cancelAnimationFrame: (id: number) => frames.delete(id) });
  const runFrames = () => { for (const [id, run] of [...frames]) { frames.delete(id); run(); } };
  const sheet = () => all(dom.doc.body, "section").find((el) => el.getAttribute("aria-label") === "Folha do fluxo de caixa projetado");
  let hold = false;
  let deliver: () => void = () => undefined;
  const respond = server({ series: (call) => {
    const answer = () => json(200, projection(call.query.get("from")!, call.query.get("to")!));
    return hold ? new Promise<Response>((resolve) => { deliver = () => resolve(answer()); }) : answer();
  } });
  const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, respond });
  const locked = () => button(container, "Imprimir")!.hasAttribute("disabled");
  for (const change of [() => type(field(container, "patio"), YARD), () => press(button(container, "Próximos 7 dias"))]) {
    hold = false;
    await press(button(container, "Imprimir"));
    assert.ok(sheet());
    hold = true;
    await change();
    runFrames();
    assert.equal(sheet(), undefined, "a folha do recorte anterior sai na troca");
    assert.equal(printed, 0);
    assert.equal(locked(), true);
    await assert.rejects(press(button(container, "Imprimir")));
    assert.equal(sheet(), undefined, "o clique logo depois da troca não monta folha");
    await release(() => deliver());
    assert.equal(locked(), false);
  }
  // Dias mostrados: o dado é o mesmo, mas a folha pedida era de outro recorte.
  await press(button(container, "Imprimir"));
  await press(kpi(container, /^A receber no período/));
  runFrames();
  assert.equal(printed, 0);
  assert.equal(sheet(), undefined);
  await press(button(container, "Imprimir"));
  await press(kpi(container, /^Saldo projetado no fim/));
  runFrames();
  assert.equal(printed, 0, "abrir o último dia volta a mostrar todos os dias: a folha filtrada sai");

  await press(button(container, "Imprimir"));
  assert.ok(plain(sheet()!).includes(`De ${br(TODAY)} a ${br(plus(TODAY, 6))} · Pátio: Pátio Norte`));
  runFrames();
  assert.equal(printed, 1, "sem troca, a folha imprime");
  await unmount();
});

test("T-07F-01: os quatro períodos e filtros de dias preservam os saldos do servidor", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: URL_TAB, respond: server() });
  try {
    for (const days of [7, 30, 60, 90]) {
      await press(button(container, `Próximos ${days} dias`));
      assert.deepEqual(
        [series().at(-1)?.query.get("from"), series().at(-1)?.query.get("to")],
        [TODAY, plus(TODAY, days - 1)],
        `período inclusivo de ${days} dias`,
      );
      assert.match(plain(container), new RegExp(`de ${days} dias`));
      assert.ok(kpi(container, /^Saldo projetado no fim do período: -R\$\s*321,09/));
    }

    const before = series().length;
    const visibleDays = () => rows(container).map((element) => element.getAttribute("data-row-key"));
    await press(kpi(container, /^A receber no período:/));
    assert.deepEqual(visibleDays(), [plus(TODAY, 2)]);
    await press(kpi(container, /^A pagar no período:/));
    assert.deepEqual(visibleDays(), [plus(TODAY, 4)]);
    await press(button(container, "Só dias com movimento"));
    assert.deepEqual(visibleDays(), [TODAY, plus(TODAY, 2), plus(TODAY, 4)]);
    assert.equal(series().length, before, "os filtros da lista usam a série carregada");
    await press(kpi(container, /^Saldo projetado no fim do período:/));
    assert.ok(row(container, plus(TODAY, 89)), "o saldo final abre o último dia mesmo fora da primeira página");
  } finally {
    await unmount();
  }
});
