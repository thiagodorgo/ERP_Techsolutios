// B-LEG-IMPRESSOS-CONF F5 — T-imp-05: a impressão da OS pinada como EXCEÇÃO APROVADA.
// Decisão do dono: Q5=A (D-DONO-0512-24-NA-RECOMENDACAO, decisoes-dono.md) — a impressão da OS não tem
// contraparte no sistema velho de pátio (LACUNA §5.3 de EM-GLOBAL-impressos-igual-legado-0512) e segue
// exceção expressa: NENHUM código de produto muda neste bloco. O oráculo
// `tests/fixtures/impressos/work-order.json` TRANSCREVE a saída medida do `PrintWorkOrderModal`
// (origin/main 589b33c26) e este teste prende a SEQUÊNCIA INTEGRAL dos textos-folha da área imprimível
// (títulos, rótulos, textos fixos, colunas, ordem), a oferta de seções por permissão (abas visíveis ∩
// imprimíveis ∩ permitidas), os estados carregando/erro/vazio, o CSS de impressão e a impressão 100%
// client-side. Mudou ordem, rótulo ou texto fixo da exceção aprovada ⇒ vermelho.
// A borda de rede (fetch) é o único dublê. Todos os dados são fictícios (repositório público).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PrintWorkOrderModal } = await import("../src/modules/work-orders/components/PrintWorkOrderModal");
import type { WorkOrderDetail } from "../src/modules/work-orders/work-orders.types";

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

const settle = async () => {
  for (let step = 0; step < 10; step += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ================================================ Oráculo (fixture) ================================================

type Expected = string | { padrao: string };
type Servicos = {
  financeiro: unknown;
  orcamentos: unknown;
  itensOrcamento: unknown;
  comentarios: unknown;
  arquivos: unknown;
};
type Fixture = {
  contexto: { tenantId: string; token: string };
  permissoes: { todas: string[]; somenteOs: string[] };
  workOrder: WorkOrderDetail & { description?: string };
  servicos: { cheios: Servicos; vazios: Servicos };
  rotas: { itensFinanceiros: string; orcamentos: string; itensOrcamento: string; comentarios: string; arquivos: string };
  secoesOferecidas: { todasPermissoes: string[]; somenteOs: string[] };
  chamadasEsperadas: { todasPermissoes: string[]; somenteOs: string[] };
  textosFixos: {
    tituloModal: string;
    intro: string;
    legenda: string;
    dicaCarregando: string;
    dicaErro: string;
    botaoVoltar: string;
    botaoImprimir: string;
    fechar: string;
    cssImpressao: string[];
  };
  sequencias: {
    inicialComDescricao: Expected[];
    integralComDescricao: Expected[];
    integralSemDescricao: Expected[];
    integralVazia: Expected[];
  };
  mimp05: { arquivo: string; ancora: string; troca: string; testeQueTemDeMorrer: string };
};

const FIX = JSON.parse(
  readFileSync(new URL("./fixtures/impressos/work-order.json", import.meta.url), "utf8"),
) as Fixture;

// ================================================ Arnês ================================================

const normalizeText = (value: string) => value.replace(/\u00A0/g, " ").replace(/\s+/g, " ").trim();

/** Tokens-folha: texto de cada elemento sem filhos-elemento, na ordem do DOM, com espaços normalizados. */
function leafTokens(root: MiniDomNode): string[] {
  const tokens: string[] = [];
  const walk = (node: MiniDomNode) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const element = child as MiniDomElement;
      const hasElementChild = element.childNodes.some((grandchild) => grandchild.nodeType === 1);
      if (!hasElementChild) {
        const value = normalizeText(element.textContent);
        if (value) tokens.push(value);
      } else {
        walk(element);
      }
    }
  };
  walk(root);
  return tokens;
}

/** A comparação T-imp: sequência campo a campo, na ordem — entrada pode ser literal ou máscara (datas). */
function assertSequence(actual: string[], expected: readonly Expected[], where: string) {
  assert.equal(actual.length, expected.length, `${where}: quantidade de textos na folha.\nMEDIDO: ${JSON.stringify(actual)}`);
  expected.forEach((entry, index) => {
    if (typeof entry === "string") {
      assert.equal(actual[index], entry, `${where}: texto ${index + 1} da sequência`);
    } else {
      assert.match(actual[index], new RegExp(entry.padrao), `${where}: texto ${index + 1} (máscara)`);
    }
  });
}

const printRoot = (container: MiniDomNode): MiniDomElement => {
  const found = elements(container, (el) => hasClass(el, "wo-print-root"))[0];
  assert.ok(found, "a área imprimível (.wo-print-root) existe no modal");
  return found;
};

const checkboxes = (container: MiniDomNode) => elements(container, (el) => el.localName === "label" && hasClass(el, "ui-checkbox"));

function inputByLabel(container: MiniDomNode, label: string): MiniDomElement {
  const box = checkboxes(container).find((el) => normalizeText(el.textContent) === label);
  assert.ok(box, `seção oferecida com o rótulo "${label}"`);
  const input = elements(box, (el) => el.localName === "input")[0];
  assert.ok(input, `input da seção "${label}"`);
  return input;
}

async function checkSection(container: MiniDomNode, label: string) {
  const input = inputByLabel(container, label);
  assert.equal(Boolean(propsOf(input).disabled), false, `seção "${label}" pronta para ser marcada`);
  const onChange = propsOf(input).onChange as (event: { target: { checked: boolean } }) => void;
  await act(async () => {
    onChange({ target: { checked: true } });
  });
  await settle();
}

async function checkAllSections(container: MiniDomNode) {
  for (const label of FIX.secoesOferecidas.todasPermissoes.slice(1)) await checkSection(container, label);
}

const buttonBy = (root: MiniDomNode, label: string) =>
  elements(root, (el) => el.localName === "button" && normalizeText(el.textContent) === label)[0];

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `elemento para clicar não encontrado: ${what}`);
  const onClick = propsOf(el).onClick as (event: unknown) => void;
  assert.equal(typeof onClick, "function", `onClick ausente em ${what}`);
  await act(async () => {
    onClick({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

// Rede: só o dublê de fetch. `calls` registra "MÉTODO caminho?consulta".
let calls: string[] = [];
const failRoutes = new Set<string>();
const holdRoutes = new Set<string>();
let holdGate: Promise<void> | null = null;
let openHold: () => void = () => {};

function holdRoute(path: string) {
  holdRoutes.add(path);
  if (!holdGate) {
    holdGate = new Promise<void>((resolve) => {
      openHold = resolve;
    });
  }
}

function releaseHold() {
  holdRoutes.clear();
  const open = openHold;
  holdGate = null;
  openHold = () => {};
  open();
}

function installFetch(servicos: Servicos) {
  calls = [];
  failRoutes.clear();
  holdRoutes.clear();
  holdGate = null;
  openHold = () => {};
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const url = new URL(`http://x${raw}`);
    calls.push(`${method} ${url.pathname}${url.search}`);
    if (failRoutes.has(url.pathname)) {
      return json(500, { error: { code: "ERR", reason: "falha_simulada", message: "falha simulada no teste" } });
    }
    if (holdRoutes.has(url.pathname) && holdGate) await holdGate;
    if (url.pathname === "/work-orders/wo-1/financial-items") return json(200, servicos.financeiro);
    if (url.pathname === "/service-quotes" && url.searchParams.get("work_order_id") === "wo-1") return json(200, servicos.orcamentos);
    if (url.pathname === "/service-quotes/q-1/items") return json(200, servicos.itensOrcamento);
    if (url.pathname === "/work-orders/wo-1/comments") return json(200, servicos.comentarios);
    if (url.pathname === "/work-orders/wo-1/attachments") return json(200, servicos.arquivos);
    return json(404, { error: { code: "ERR", reason: "rota_nao_prevista", message: "rota não prevista no teste" } });
  }) as typeof fetch;
}

async function mountModal(permissions: readonly string[], workOrder: WorkOrderDetail = FIX.workOrder) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(PrintWorkOrderModal, { workOrder, context: FIX.contexto, permissions, onClose: () => {} }));
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

// ================================================ Testes (T-imp-05) ================================================

test("T-imp-05 seções oferecidas: aba visível ∩ imprimível ∩ permitida, na ordem exata da exceção aprovada", async () => {
  installFetch(FIX.servicos.cheios);
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  assert.deepEqual(
    checkboxes(view.container).map((el) => normalizeText(el.textContent)),
    FIX.secoesOferecidas.todasPermissoes,
    "com todas as permissões: as 5 seções, na ordem",
  );
  await view.unmount();

  installFetch(FIX.servicos.cheios);
  const restrita = await mountModal(FIX.permissoes.somenteOs);
  await settle();
  assert.deepEqual(
    checkboxes(restrita.container).map((el) => normalizeText(el.textContent)),
    FIX.secoesOferecidas.somenteOs,
    "sem permissão de financeiro/orçamento: essas seções nem são oferecidas",
  );
  assert.deepEqual(
    calls.slice().sort(),
    FIX.chamadasEsperadas.somenteOs,
    "seção não oferecida não consulta a rede",
  );
  await restrita.unmount();
});

test("T-imp-05 sequência inicial: só 'Informações gerais' nasce marcada e só ela vai à folha", async () => {
  installFetch(FIX.servicos.cheios);
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  const marcadas = FIX.secoesOferecidas.todasPermissoes.map((label) => Boolean(propsOf(inputByLabel(view.container, label)).checked));
  assert.deepEqual(marcadas, [true, false, false, false, false], "só Informações gerais nasce marcada");
  assertSequence(leafTokens(printRoot(view.container)), FIX.sequencias.inicialComDescricao, "sequência inicial");
  await view.unmount();
});

test("T-imp-05 sequência integral da exceção aprovada: as 5 seções, campo a campo, na ordem", async () => {
  installFetch(FIX.servicos.cheios);
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  await checkAllSections(view.container);
  assertSequence(leafTokens(printRoot(view.container)), FIX.sequencias.integralComDescricao, "sequência integral");
  assert.deepEqual(
    calls.slice().sort(),
    FIX.chamadasEsperadas.todasPermissoes,
    "as MESMAS rotas das abas do hub — nenhuma rota nova de impressão",
  );
  await view.unmount();
});

test("T-imp-05 linha condicional: sem descrição a linha 'Descrição:' não existe (nada é fabricado)", async () => {
  installFetch(FIX.servicos.cheios);
  const { description: _semUso, ...semDescricao } = FIX.workOrder;
  const view = await mountModal(FIX.permissoes.todas, semDescricao as WorkOrderDetail);
  await settle();
  await checkAllSections(view.container);
  assertSequence(leafTokens(printRoot(view.container)), FIX.sequencias.integralSemDescricao, "sequência sem descrição");
  await view.unmount();
});

test("T-imp-05 vazio honesto: seção sem linhas imprime o texto fixo do estado vazio, nunca linhas inventadas", async () => {
  installFetch(FIX.servicos.vazios);
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  await checkAllSections(view.container);
  assertSequence(leafTokens(printRoot(view.container)), FIX.sequencias.integralVazia, "sequência com serviços vazios");
  await view.unmount();
});

test("T-imp-05 seção que FALHOU: desabilitada com dica, fora do papel mesmo com as demais imprimindo", async () => {
  installFetch(FIX.servicos.cheios);
  failRoutes.add("/work-orders/wo-1/financial-items");
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  assert.equal(Boolean(propsOf(inputByLabel(view.container, "Financeiro")).disabled), true, "seção com erro fica desabilitada");
  assert.match(normalizeText(text(view.container)), /não foi possível carregar/, "dica de erro ao lado da seção");
  for (const label of ["Orçamento", "Comentários", "Arquivos"]) await checkSection(view.container, label);
  const tokens = leafTokens(printRoot(view.container));
  assert.ok(!tokens.includes("Financeiro"), "a seção que falhou não vai ao papel");
  assert.ok(tokens.includes("Orçamento"), "as seções prontas continuam indo ao papel");
  await view.unmount();
});

test("T-imp-05 carregando: seção não pronta fica desabilitada com dica e fora do papel; pronta, volta a ser oferecida", async () => {
  installFetch(FIX.servicos.cheios);
  holdRoute("/work-orders/wo-1/financial-items");
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  assert.equal(Boolean(propsOf(inputByLabel(view.container, "Financeiro")).disabled), true, "carregando: desabilitada");
  assert.match(normalizeText(text(view.container)), /carregando…/, "dica de carregamento");
  assert.ok(!leafTokens(printRoot(view.container)).includes("Financeiro"), "carregando: fora do papel");
  releaseHold();
  await settle();
  assert.equal(Boolean(propsOf(inputByLabel(view.container, "Financeiro")).disabled), false, "pronta: habilitada de novo");
  await view.unmount();
});

test("T-imp-05 impressão 100% client-side: 'Imprimir' chama window.print() uma única vez, sem rota de impressão na rede", async () => {
  installFetch(FIX.servicos.cheios);
  printCalls = 0;
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  const imprimir = buttonBy(view.container, FIX.textosFixos.botaoImprimir);
  assert.ok(imprimir, "botão Imprimir existe");
  assert.equal(Boolean(propsOf(imprimir).disabled), false, "com seleção pronta, Imprimir está habilitado");
  await press(imprimir, "Imprimir");
  assert.equal(printCalls, 1, "window.print() chamado exatamente uma vez");
  assert.ok(!calls.some((call) => /print|pdf/i.test(call)), "nenhuma rota de impressão/PDF no backend");
  await view.unmount();
});

test("T-imp-05 textos fixos e CSS de impressão: título, intro com o código da OS, legenda, botões, fechar e regras @media", async () => {
  installFetch(FIX.servicos.cheios);
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  const tela = normalizeText(text(view.container));
  const fixos = FIX.textosFixos;
  assert.ok(tela.includes(fixos.tituloModal), "título do modal");
  assert.ok(tela.includes(fixos.intro), "intro cita o código da OS");
  assert.ok(tela.includes(fixos.legenda), "legenda 'Seções'");
  assert.ok(buttonBy(view.container, fixos.botaoVoltar), "botão Voltar");
  assert.ok(buttonBy(view.container, fixos.botaoImprimir), "botão Imprimir");
  assert.equal(
    elements(view.container, (el) => el.localName === "button" && el.getAttribute("aria-label") === fixos.fechar).length,
    1,
    "fechar por aria-label",
  );
  const style = elements(view.container, (el) => el.localName === "style")[0];
  assert.ok(style, "o CSS de impressão está no modal");
  for (const regra of fixos.cssImpressao) assert.ok(style.textContent.includes(regra), `CSS de impressão contém ${regra}`);
  await view.unmount();
});

test("T-imp-05 nada técnico no papel: slugs, permissões e termos de código nunca entram na área imprimível", async () => {
  installFetch(FIX.servicos.cheios);
  const view = await mountModal(FIX.permissoes.todas);
  await settle();
  await checkAllSections(view.container);
  const folha = normalizeText(text(printRoot(view.container)));
  assert.doesNotMatch(
    folha,
    /\btenant\b|work_orders:read|work_order_financials|service_quotes:read|informacoes-gerais|PRINTABLE|window\.print|loading|status/i,
    "a folha fala só a língua do negócio",
  );
  await view.unmount();
});