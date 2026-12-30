import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-ASS-10b (T5) · R-UI-1 reenunciada (plano v2 §8.1, T-UI-1; Emenda 1, A8-r2) e o padrão de blocos clicáveis (T-UI-2).
// (a) A, B e C recebem o MESMO `CloudBillingView` e não importam adapter, service nem hook; (b) com valores de dinheiro
// ÚNICOS no fixture, o texto de cada bloco (`data-alvo`) é o literal formatado do campo que a tabela do §6.3 aponta;
// (c) todo "R$" exibido pertence aos valores do modelo — o texto de escala dos eixos (`data-escala`, gerado SÓ pelos
// componentes da biblioteca) fica de fora; (d) o mesmo `alvo` dá a mesma lista de linhas nas aparências.
// As aparências presentes no ramo são descobertas pelos arquivos `views/CloudBillingView?.tsx` (a F4 traz a A; o Dev-B
// acrescenta B e C nas F5 e F6, com a tabela (b) de cada uma).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { fixtureModel, fixtureData, fixtureSeries, fixtureGroupDetails, decimalsOf, CURRENT_MONTH, TODAY } = await import("./helpers/cloud-billing.fixture");
const { formatBRL, formatBRLCompact, formatPct } = await import("../src/modules/platform/cloud-billing/cloud-billing.money");
const state = await import("../src/modules/platform/cloud-billing/cloud-billing.state");
const { NO_WRITE_ACCESS } = await import("../src/modules/platform/cloud-billing/cloud-billing.access");

type ViewProps = import("../src/modules/platform/cloud-billing/views/cloudBilling.shared").CloudBillingViewProps;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(HERE, "../src/modules/platform/cloud-billing/views");
const LETTERS = ["A", "B", "C"].filter((letter) => existsSync(path.join(VIEWS_DIR, `CloudBillingView${letter}.tsx`)));
const VIEWS: Record<string, (props: ViewProps) => unknown> = {};
for (const letter of LETTERS) {
  const module = (await import(`../src/modules/platform/cloud-billing/views/CloudBillingView${letter}`)) as Record<string, (props: ViewProps) => unknown>;
  VIEWS[letter] = module[`CloudBillingView${letter}`]!;
}

const plain = (value: string) => value.replace(/\s/g, " ");
const noop = () => undefined;
const FULL_ACCESS = { importCosts: true, readImports: true, runAllocation: true, manageBilling: true, createAdmin: true };

function props(model: import("../src/modules/platform/cloud-billing/cloud-billing.state").CloudBillingView, over: Partial<ViewProps> = {}): ViewProps {
  return { model, access: FULL_ACCESS, onTarget: noop, onToggleRow: noop, onClearTarget: noop, onMode: noop, onSearch: noop, onMonth: noop, onAction: noop, onRetrySeries: noop, ...over };
}

async function mount(element: unknown): Promise<{ readonly container: MiniDomElement; readonly unmount: () => Promise<void> }> {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(element as never);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

/** O texto visível, sem o que está dentro de `[data-escala]` (o texto de escala dos eixos). */
function visibleTextWithoutScale(node: MiniDomNode): string {
  if (node.nodeType === 3) return (node as unknown as { data: string }).data;
  if (node.nodeType === 1 && (node as MiniDomElement).hasAttribute("data-escala")) return " ";
  return node.childNodes.map(visibleTextWithoutScale).join(" ");
}

test("T-UI-1 (a) as aparências recebem o mesmo modelo e não importam adapter, service nem hook", () => {
  assert.ok(LETTERS.includes("A"), "a aparência A existe");
  for (const file of readdirSync(VIEWS_DIR).filter((name) => /\.tsx?$/.test(name))) {
    const source = readFileSync(path.join(VIEWS_DIR, file), "utf8");
    assert.doesNotMatch(source, /from "\.\.\/cloud-billing\.(adapter|service)"|from "\.\.\/useCloudBilling(Actions)?"/, `${file} importa camada de dados`);
  }
  for (const letter of LETTERS) {
    const source = readFileSync(path.join(VIEWS_DIR, `CloudBillingView${letter}.tsx`), "utf8");
    assert.match(source, new RegExp(`export function CloudBillingView${letter}\\(props: CloudBillingViewProps\\)`), `${letter} recebe CloudBillingViewProps (o modelo único)`);
    assert.match(source, new RegExp(`data-aparencia="${letter}"`));
  }
});

test("T-UI-1 (b) A: o texto de cada bloco é o literal formatado do campo que o §6.3 aponta", async () => {
  const model = fixtureModel();
  const g = model.global!;
  const line = (id: string) => model.lines.find((item) => item.tenantId === id)!;
  // a tabela do §6.3 para a aparência A (indicadores, "Para onde vai o custo", "Maior custo", "O que pede atenção")
  const TABLE_A: Record<string, string[]> = {
    custo: [formatBRL(g.totalCost)],
    plat: [formatBRL(g.platformOwnCost)],
    nr: [formatBRL(g.unallocatedOther)],
    res: [formatBRL(g.roundingResidualCost), formatBRL(g.conversionResidualCost)],
    sub: [formatBRL(g.subscriptionTotal)],
    margem: [formatBRL(g.margin), formatPct(g.marginPct)],
    alerta: ["2"],
    semass: ["2"],
    orgs: [formatBRL(g.tenantsCost)],
    arr: [formatBRL(g.roundingResidualCost)],
    conv: [formatBRL(g.conversionResidualCost)],
    "org:t1": [formatBRL(line("t1").allocatedCost)],
    "org:t2": [formatBRL(line("t2").allocatedCost)],
    "org:t4": [formatBRL(line("t4").allocatedCost)],
    "alert:warning": ["1 organização com custo"],
    est: ["1 assinatura é estimativa"],
  };
  const { container, unmount } = await mount(React.createElement(VIEWS.A as never, props(model) as never));
  try {
    for (const [alvo, expected] of Object.entries(TABLE_A)) {
      const blocks = elements(container, (el) => el.getAttribute("data-alvo") === alvo);
      assert.ok(blocks.length > 0, `bloco ${alvo} ausente na A`);
      for (const block of blocks) for (const literal of expected) assert.ok(plain(text(block)).includes(plain(literal)), `bloco ${alvo}: falta ${plain(literal)} em "${plain(text(block))}"`);
    }
  } finally {
    await unmount();
  }
});

const MINUS = String.fromCharCode(0x2212);

test("T-UI-1 (c) todo R$ exibido pertence aos valores do modelo; a escala dos eixos sai pela marca data-escala", async () => {
  assert.ok(LETTERS.includes("A"), "controle de vacuidade: a aparência A existe");
  const variants = [state.INITIAL_UI, { ...state.INITIAL_UI, aberta: "t:t2" }, { ...state.INITIAL_UI, modo: "group" as const, aberta: "g:g1" }, { ...state.INITIAL_UI, modo: "global" as const, aberta: "p:orgs" }];
  for (const letter of LETTERS) {
    for (const ui of variants) {
      const model = fixtureModel(ui);
      const allowed = new Set<string>();
      for (const decimal of decimalsOf(model)) {
        allowed.add(plain(formatBRL(decimal as never)));
        allowed.add(plain(formatBRLCompact(decimal as never)));
      }
      const { container, unmount } = await mount(React.createElement(VIEWS[letter] as never, props(model) as never));
      try {
        const scales = elements(container, (el) => el.hasAttribute("data-escala"));
        // a C não tem gráfico com eixo (a ponte e a margem mês a mês desenham sem escala, como na maquete). J-567 (CV-3): o
        // detalhe aberto da organização também não (a série dele é a linha de tendência sem texto da referência)
        const axisExpected = letter !== "C";
        if (axisExpected) assert.ok(scales.length > 0, `${letter}: o eixo da biblioteca marca a escala (controle de vacuidade da exclusão)`);
        else assert.equal(scales.length, 0, `${letter} ${JSON.stringify(ui)}: sem eixo, nenhuma escala`);
        // J-567 (CV-6): o sinal de menos é o U+2212 da referência (o hífen continua aceito, para não esconder um valor)
        const shown = plain(visibleTextWithoutScale(container)).match(/[-−]?R\$ [\d.]+(,\d+)?( mil| mi)?/g) ?? [];
        assert.ok(shown.length > 10, `${letter}: controle de vacuidade (R$ achados: ${shown.length})`);
        // o "−" do degrau que tira, na ponte da C (biblioteca), é sinal de apresentação de um valor do servidor
        const strays = shown.filter((value) => !allowed.has(value) && !(value.startsWith(MINUS) && allowed.has(value.slice(1))));
        assert.deepEqual(strays, [], `${letter} ${JSON.stringify(ui)}: R$ que não vem do modelo`);
      } finally {
        await unmount();
      }
    }
  }
});

test("T-UI-1 (d) o mesmo alvo dá a mesma lista de linhas, na ordem do modelo, em todas as aparências", async () => {
  assert.ok(LETTERS.includes("A"), "controle de vacuidade: a aparência A existe");
  for (const alvo of [null, "alerta", "semass", "custo", "org:t2", "faixa:neg", "est"]) {
    const ui = alvo ? state.selectTarget(state.INITIAL_UI, alvo) : state.INITIAL_UI;
    const model = fixtureModel(ui);
    const expected = model.tenantRows.map((line) => `t:${line.tenantId}`);
    for (const letter of LETTERS) {
      const { container, unmount } = await mount(React.createElement(VIEWS[letter] as never, props(model) as never));
      try {
        const rows = elements(container, (el) => el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key"));
        assert.deepEqual(rows, expected, `${letter} com alvo ${alvo}`);
      } finally {
        await unmount();
      }
    }
  }
});

function Harness({ View }: { readonly View: (props: ViewProps) => unknown }) {
  const [ui, setUi] = React.useState(state.INITIAL_UI);
  const data = React.useMemo(() => fixtureData(), []);
  const model = state.buildCloudBillingView({ data, series: fixtureSeries(), groupDetails: fixtureGroupDetails(), ui, currentMonth: CURRENT_MONTH, today: TODAY });
  return React.createElement(View as never, {
    ...props(model),
    access: NO_WRITE_ACCESS,
    onTarget: (key: string) => setUi((current) => state.selectTarget(current, key, model.parcels)),
    onToggleRow: (rowId: string) => setUi((current) => state.toggleRow(current, rowId)),
    onClearTarget: () => setUi((current) => state.clearTarget(current)),
    onMode: (modo: "tenant" | "group" | "global") => setUi((current) => state.setListMode(current, modo)),
    onSearch: (value: string) => setUi((current) => state.setSearch(current, value)),
  } as never);
}

const rowKeys = (container: MiniDomElement) => elements(container, (el) => el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key"));
const click = async (el: MiniDomElement) => act(async () => (propsOf(el).onClick as () => void)());

test("T-UI-2 indicador filtra e publica aria-pressed; a faixa sai com um clique; a linha abre o detalhe logo abaixo, um por vez", async () => {
  assert.ok(LETTERS.includes("A"), "controle de vacuidade: a aparência A existe");
  for (const letter of LETTERS) {
    const { container, unmount } = await mount(React.createElement(Harness, { View: VIEWS[letter]! }));
    try {
      assert.equal(rowKeys(container).length, 5, `${letter}: 5 organizações sem filtro`);
      const alerta = elements(container, (el) => el.localName === "button" && el.parentNode instanceof Object && (el.parentNode as MiniDomElement).getAttribute?.("data-alvo") === "alerta")[0]!;
      assert.ok(alerta, `${letter}: o indicador "em alerta" é botão`);
      await click(alerta);
      assert.equal(alerta.getAttribute("aria-pressed"), "true", `${letter}: aria-pressed no bloco que filtra`);
      assert.deepEqual(rowKeys(container), ["t:t1", "t:t2"], `${letter}: só as críticas e de atenção`);
      const chip = elements(container, (el) => el.getAttribute("aria-label") === "Tirar o filtro")[0]!;
      assert.match(text(chip.parentNode as MiniDomElement), /Em alerta/);
      await click(chip);
      assert.equal(rowKeys(container).length, 5, `${letter}: a faixa sai com um clique`);
      assert.equal(elements(container, (el) => el.getAttribute("aria-label") === "Tirar o filtro").length, 0);

      const row = (key: string) => elements(container, (el) => el.getAttribute("data-row-key") === key)[0]!;
      await click(row("t:t1"));
      assert.equal(row("t:t1").getAttribute("aria-expanded"), "true");
      const detail = elements(container, (el) => el.getAttribute("data-detalhe") === "t:t1")[0]!;
      assert.ok(detail, `${letter}: o detalhe abre`);
      // logo abaixo: o detalhe está na linha seguinte da tabela
      const next = (row("t:t1") as unknown as { nextSibling: MiniDomElement }).nextSibling;
      assert.ok(next && elements(next, (el) => el.getAttribute("data-detalhe") === "t:t1").length === 1, `${letter}: detalhe logo abaixo da linha`);
      await click(row("t:t2"));
      assert.equal(row("t:t1").getAttribute("aria-expanded"), "false", `${letter}: abrir outra fecha a primeira`);
      assert.equal(elements(container, (el) => el.hasAttribute("data-detalhe")).length, 1, `${letter}: um detalhe aberto por vez`);
    } finally {
      await unmount();
    }
  }
});

// ---- B · Analítica (F5 do Dev-B) -------------------------------------------------------------------------------------
test("T-UI-1 (b) B: o texto de cada bloco é o literal formatado do campo que o §6.3 aponta", async () => {
  assert.ok(LETTERS.includes("B"), "a aparência B existe");
  const model = fixtureModel();
  const g = model.global!;
  // a tabela do §6.3 para a aparência B: os 4 indicadores grandes (com tendência), os 4 pequenos e "Para onde vai o custo"
  const TABLE_B: Record<string, string[]> = {
    sub: [formatBRL(g.subscriptionTotal)],
    custo: [formatBRL(g.totalCost)],
    margem: [formatBRL(g.margin), formatPct(g.marginPct)],
    alerta: ["2"],
    plat: [formatBRL(g.platformOwnCost)],
    nr: [formatBRL(g.unallocatedOther)],
    res: [formatBRL(g.roundingResidualCost)],
    semass: ["2"],
    orgs: [formatBRL(g.tenantsCost)],
    arr: [formatBRL(g.roundingResidualCost)],
    conv: [formatBRL(g.conversionResidualCost)],
  };
  const { container, unmount } = await mount(React.createElement(VIEWS.B as never, props(model) as never));
  try {
    // O fechamento e a ponte também filtram por custo e margem. Aqui medimos os blocos originais da Analítica.
    const analyticBlocks = elements(container, (el) => ["cb-kpis", "cb-mini-grid", "cb-ana"].includes(el.getAttribute("class") ?? ""));
    for (const [alvo, expected] of Object.entries(TABLE_B)) {
      const blocks = analyticBlocks.flatMap((section) => elements(section, (el) => el.getAttribute("data-alvo") === alvo));
      assert.ok(blocks.length > 0, `bloco ${alvo} ausente na B`);
      for (const block of blocks) for (const literal of expected) assert.ok(plain(text(block)).includes(plain(literal)), `bloco ${alvo}: falta ${plain(literal)} em "${plain(text(block))}"`);
    }
    // dispersão: um ponto por organização com custo; o texto acessível traz os literais de assinatura e custo da linha
    for (const line of model.lines.filter((item) => item.allocatedCost !== null)) {
      const point = elements(container, (el) => el.getAttribute("data-alvo") === `org:${line.tenantId}` && el.getAttribute("role") === "button")[0];
      assert.ok(point, `ponto da organização ${line.tenantId}`);
      const aria = plain(point.getAttribute("aria-label") ?? "");
      assert.ok(aria.includes(plain(formatBRL(line.allocatedCost))), `ponto ${line.tenantId}: custo literal em "${aria}"`);
      assert.ok(aria.includes(plain(formatBRL(line.subscriptionAmount))), `ponto ${line.tenantId}: assinatura literal em "${aria}"`);
    }
    // os 6 meses em barras, cada mês um botão; o dólar do mês com a versão
    const analytics = analyticBlocks.find((section) => section.getAttribute("class") === "cb-ana");
    assert.ok(analytics);
    assert.equal(elements(analytics, (el) => el.hasAttribute("data-mes") && el.getAttribute("role") === "button").length, 6, "6 meses no gráfico de barras");
    assert.match(plain(text(container)), /Dólar de outubro: 5,412300 \(versão 2\)/);
  } finally {
    await unmount();
  }
});

test("T-UI-1 (b′) B: dispersão, situação, faixa e indicador pequeno filtram a lista (alvo do modelo)", async () => {
  assert.ok(LETTERS.includes("B"), "a aparência B existe");
  const targets: string[] = [];
  const model = fixtureModel(state.selectTarget(state.INITIAL_UI, "org:t1"));
  const { container, unmount } = await mount(React.createElement(VIEWS.B as never, props(model, { onTarget: (key: string) => targets.push(key) }) as never));
  try {
    const point = elements(container, (el) => el.getAttribute("data-alvo") === "org:t1" && el.getAttribute("role") === "button")[0]!;
    assert.equal(point.getAttribute("aria-pressed"), "true", "o ponto do alvo publica aria-pressed");
    await click(point);
    const legend = elements(container, (el) => el.localName === "button" && /^Crítico: 1/.test(el.getAttribute("aria-label") ?? ""))[0]!;
    assert.ok(legend, "a legenda da situação é botão");
    await click(legend);
    const band = elements(container, (el) => el.localName === "button" && /^Negativa: 1 organização/.test(el.getAttribute("aria-label") ?? ""))[0]!;
    assert.ok(band, "a coluna da faixa negativa é botão");
    await click(band);
    const mini = elements(container, (el) => el.localName === "button" && (el.parentNode as MiniDomElement).getAttribute?.("data-alvo") === "plat")[0]!;
    assert.ok(mini, "o indicador pequeno é botão");
    await click(mini);
    assert.deepEqual(targets, ["org:t1", "alert:critical", "faixa:neg", "plat"]);
  } finally {
    await unmount();
  }
});

// ---- C · Fechamento e grupos (F6 do Dev-B) ---------------------------------------------------------------------------
const hasClass = (el: MiniDomElement, name: string) => (el.getAttribute("class") ?? "").split(/\s+/).includes(name);

test("T-UI-1 (b) B: fechamento, ponte e grupos — o texto de cada bloco é o literal formatado do campo que o §6.3 aponta", async () => {
  const model = fixtureModel();
  const g = model.global!;
  const min = model.minMarginLine!;
  const groupLine = (id: string | null) => model.groupRows.find((row) => row.line.groupId === id)!.line;
  // a ponte "da assinatura à margem" (7 degraus; o valor final é o literal `global.margin`, nunca a soma dos degraus)
  const BRIDGE: Record<string, string[]> = {
    sub: [formatBRL(g.subscriptionTotal)],
    custo: [formatBRL(g.tenantsCost)],
    plat: [formatBRL(g.platformOwnCost)],
    nr: [formatBRL(g.unallocatedOther)],
    arr: [formatBRL(g.roundingResidualCost)],
    conv: [formatBRL(g.conversionResidualCost)],
    margem: [formatBRL(g.margin), formatPct(g.marginPct)],
  };
  // os 3 indicadores pequenos (custo total, margem global, menor margem), as contagens do fechamento e os grupos do painel
  const BLOCKS: Record<string, string[]> = {
    custo: [formatBRL(g.totalCost)],
    margem: [formatBRL(g.margin), formatPct(g.marginPct)],
    [`org:${min.tenantId}`]: [formatPct(min.marginPct), min.tenantName],
    est: ["1"],
    alerta: ["2"],
    semass: ["2"],
    "grp:g1": [formatBRL(groupLine("g1").margin), formatPct(groupLine("g1").marginPct)],
    "grp:sem": [formatBRL(groupLine(null).margin)],
  };
  const { container, unmount } = await mount(React.createElement(VIEWS.B as never, props(model) as never));
  try {
    for (const [alvo, expected] of Object.entries(BRIDGE)) {
      const step = elements(container, (el) => hasClass(el, "ui-step-bridge__step") && el.getAttribute("data-alvo") === alvo)[0];
      assert.ok(step, `degrau ${alvo} ausente na ponte da B`);
      for (const literal of expected) assert.ok(plain(text(step)).includes(plain(literal)), `degrau ${alvo}: falta ${plain(literal)} em "${plain(text(step))}"`);
    }
    const bridge = elements(container, (el) => hasClass(el, "cb-mini-grid--3"))[0]!;
    const closingCard = elements(container, (el) => el.getAttribute("aria-label") === "Fechamento de outubro")[0]!;
    const groups = elements(container, (el) => el.getAttribute("aria-label") === "Grupos econômicos")[0]!;
    for (const [alvo, expected] of Object.entries(BLOCKS)) {
      const scope = alvo.startsWith("grp:") ? groups : ["est", "alerta", "semass"].includes(alvo) ? closingCard : bridge;
      const blocks = elements(scope, (el) => hasClass(el, "cb-alvo") && el.getAttribute("data-alvo") === alvo);
      assert.ok(blocks.length > 0, `bloco ${alvo} ausente na B`);
      for (const block of blocks) for (const literal of expected) assert.ok(plain(text(block)).includes(plain(literal)), `bloco ${alvo}: falta ${plain(literal)} em "${plain(text(block))}"`);
    }
    // a lista de fechamento traz o arquivo, o rateio e o dólar do mês, do modelo
    const closing = plain(text(elements(container, (el) => el.getAttribute("aria-label") === "Fechamento de outubro")[0]!));
    assert.match(closing, /Arquivo de custo importado/);
    // J-567 (CV-9, CV-14): a moeda pelo nome ("dólar", não "USD"), o rateio automático dito, e a data curta da referência
    assert.match(closing, /3\.214 linhas · dólar/);
    assert.doesNotMatch(closing, /USD/);
    assert.match(closing, /Rateio do mês concluído/);
    assert.match(closing, /rodou sozinho depois da importação/);
    assert.match(closing, /Dólar do mês digitado/);
    assert.match(closing, /5,412300 · versão 2 · 05\/11(?!\/)/);
    // a margem mês a mês: os 6 meses, e o mês da tela mostra o literal da margem global e o dólar dele
    const marginCard = elements(container, (el) => el.getAttribute("aria-label") === "Margem mês a mês")[0]!;
    const months = elements(marginCard, (el) => el.hasAttribute("data-mes") && el.localName === "button");
    assert.equal(months.length, 6, "6 meses na margem mês a mês");
    const october = months.find((el) => el.getAttribute("data-mes") === "2026-10")!;
    assert.ok(plain(text(october)).includes(plain(formatBRL(g.margin))), `outubro: ${plain(text(october))}`);
    assert.match(plain(text(october)), /dólar 5,4123/);
    // o agendado do grupo (dos detalhes dos grupos) e o grupo sem organização no mês
    assert.match(plain(text(container)), /Agendado: Reboque Rápido Norte entra no Grupo Vale em 01\/12\/2026/);
    assert.match(plain(text(container)), /Grupo Vazio\s*sem organizações em outubro/);
  } finally {
    await unmount();
  }
});

test("T-UI-1 (b′) B: degrau, item do fechamento e grupo filtram; a ação ao lado abre a janela; sem permissão, não há escrita", async () => {
  const targets: string[] = [];
  const actions: string[] = [];
  const model = fixtureModel({ ...state.INITIAL_UI, modo: "group", aberta: "g:g1" });
  const handlers = { onTarget: (key: string) => targets.push(key), onAction: (action: { kind: string }) => actions.push(action.kind) };
  const full = await mount(React.createElement(VIEWS.B as never, props(model, handlers as never) as never));
  try {
    const group = elements(full.container, (el) => el.localName === "button" && (el.parentNode as MiniDomElement).getAttribute?.("data-alvo") === "grp:g1")[0]!;
    assert.equal(group.getAttribute("aria-pressed"), "true", "o grupo aberto na lista publica aria-pressed no painel");
    await click(group);
    const step = elements(full.container, (el) => hasClass(el, "ui-step-bridge__step") && el.getAttribute("data-alvo") === "plat")[0]!;
    await click(step);
    const closing = elements(full.container, (el) => el.getAttribute("aria-label") === "Fechamento de outubro")[0]!;
    const alert = elements(closing, (el) => el.localName === "button" && (el.parentNode as MiniDomElement).getAttribute?.("data-alvo") === "alerta")[0]!;
    await click(alert);
    const file = elements(full.container, (el) => el.getAttribute("data-fechamento") === "arquivo" && el.localName === "button")[0]!;
    await click(file);
    const dollar = elements(full.container, (el) => el.getAttribute("data-fechamento") === "dolar" && el.localName === "button")[0]!;
    assert.match(text(dollar), /Corrigir/);
    await click(dollar);
    assert.deepEqual(targets, ["grp:g1", "plat", "alerta"]);
    assert.deepEqual(actions, ["imports", "fx"]);
    assert.match(text(full.container), /Novo grupo/);
    assert.match(text(full.container), /Rodar de novo/);
  } finally {
    await full.unmount();
  }
  const readOnly = await mount(React.createElement(VIEWS.B as never, props(model, { access: NO_WRITE_ACCESS }) as never));
  try {
    const html = text(readOnly.container);
    assert.doesNotMatch(html, /Novo grupo|Rodar de novo|Corrigir|Importar arquivo de custo/, "sem permissão, nenhum botão de escrita");
    const dollar = elements(readOnly.container, (el) => el.getAttribute("data-fechamento") === "dolar" && el.localName === "button")[0]!;
    assert.match(text(dollar), /Ver/, "o dólar vira \"Ver\" (o histórico)");
    assert.equal(elements(readOnly.container, (el) => el.getAttribute("data-fechamento") === "arquivo" && el.localName === "button").length, 0, "sem ler importações, o item do arquivo só informa");
  } finally {
    await readOnly.unmount();
  }
});

test("T-UI-2 B: lista por grupo e início por organização", async () => {
  const organized = await mount(React.createElement(VIEWS.B as never, props(fixtureModel(state.INITIAL_UI)) as never));
  try {
    const tab = elements(organized.container, (el) => el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") === "true")[0];
    assert.ok(tab);
    assert.match(text(tab), /Por organização/);
  } finally {
    await organized.unmount();
  }
  const grouped = state.setListMode(state.INITIAL_UI, "group");
  const { container, unmount } = await mount(React.createElement(VIEWS.B as never, props(fixtureModel(grouped)) as never));
  try {
    const keys = rowKeys(container);
    assert.ok(keys.length > 0 && keys.every((key) => (key ?? "").startsWith("g:")), `a B mostra as linhas por grupo: ${JSON.stringify(keys)}`);
    const tab = elements(container, (el) => el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") === "true")[0];
    assert.ok(tab, "uma aba escolhida");
    assert.match(text(tab), /Por grupo/);
  } finally {
    await unmount();
  }
});

test("CA-14 D4 Custo da nuvem: a visão analítica reúne fechamento, margem mensal, grupos e maiores custos", async () => {
  const model = fixtureModel({ ...state.INITIAL_UI, modo: "group", aberta: "g:g1" });
  const actions: string[] = [];
  const values = props(model, { onAction: (action) => actions.push(action.kind) });
  const page = await mount(React.createElement(VIEWS.B as never, values as never));
  try {
    const control = elements(page.container, (el) => el.getAttribute("data-fechamento") === "dolar" && el.localName === "button")[0];
    assert.ok(control, "a própria lista analítica deve oferecer a ação do dólar no fechamento");
    await click(control);
    assert.deepEqual(actions, ["fx"]);
    for (const label of ["Da assinatura à margem", "Margem mês a mês", "Maior custo por organização", "O que pede atenção", "Grupos"]) {
      assert.ok(text(page.container).includes(label), label);
    }
  } finally {
    await page.unmount();
  }

  const readOnly = await mount(React.createElement(VIEWS.B as never, props(model, { access: NO_WRITE_ACCESS }) as never));
  try {
    assert.doesNotMatch(text(readOnly.container), /Novo grupo|Rodar de novo|Corrigir|Importar arquivo de custo/);
  } finally {
    await readOnly.unmount();
  }
});

test("F7: Custo da nuvem usa os painéis compartilhados sem a variante C", () => {
  assert.equal(existsSync(path.join(VIEWS_DIR, "CloudBillingViewC.tsx")), false);
  assert.equal(existsSync(path.join(VIEWS_DIR, "CloudBillingClosingPanels.tsx")), true);
});
