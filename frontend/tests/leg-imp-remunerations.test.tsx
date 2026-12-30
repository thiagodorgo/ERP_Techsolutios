// B-LEG-IMPRESSOS-CONF F9 — T-imp-09: impresso de remunerações exatamente como aprovado na exceção Q5 = A.
// O oráculo prende a sequência integral da folha atual, os adapters reais, o relógio, o mecanismo de impressão e §2.8.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { CommissionCalculation } from "../src/modules/finance/commissions/commissions.types";
import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

type Elemento = { tipo: "titulo" | "carimbo"; texto: string } | { tipo: "cabecalho" | "linha" | "total"; celulas: string[] };
type CampoFormatado = { rotulo: string; funcao: string; entrada: string | number | null; saida: string };
type Variante = { nome: string; indice: number; origem: string; situacao: string };
type Fixture = {
  documento: string;
  decisao: string;
  fonte: string;
  relogioFixo: string;
  modal: { titulo: string; papel: string };
  classes: { areaImprimivel: string; areaOcultaNaImpressao: string; secao: string };
  css: { regras: string[] };
  tipografia: Record<string, Record<string, string> | string>;
  caso: { professionalName: string; periodLabel: string; calculations: CommissionCalculation[]; total: number };
  sequencia: Elemento[];
  totalDeSecoes: number;
  totalDeLinhas: number;
  formatacao: { fonteUnica: string; campos: CampoFormatado[] };
  variantes: Variante[];
  areaOculta: { descricao: string; intro: string; botoes: string[] };
  allowlist: { regra: string; nuncaNoImpresso: string[] };
};

const fixtureUrl = new URL("./fixtures/impressos/remunerations.json", import.meta.url);
const fixtureText = readFileSync(fixtureUrl, "utf8");
const FIX = JSON.parse(fixtureText) as Fixture;

const RealDate = globalThis.Date;
const INSTANTE = new RealDate(FIX.relogioFixo).getTime();
class FixedDate extends RealDate {
  constructor(value?: string | number | Date) {
    super(value === undefined ? INSTANTE : value instanceof RealDate ? value.getTime() : value);
  }
  static override now() {
    return INSTANTE;
  }
}
globalThis.Date = FixedDate as DateConstructor;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PrintRemuneracoesModal } = await import("../src/modules/finance/commissions/components/PrintRemuneracoesModal");
const { formatBRL, formatCommissionDate, getCommissionSourceLabel, getSettlementLabel, isCalculationSettled } =
  await import("../src/modules/finance/commissions/commissions.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node));
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

function abreImpressao(onClose: () => void = () => {}): React.ReactElement {
  return h(PrintRemuneracoesModal, { ...FIX.caso, onClose });
}

function areaImprimivel(container: MiniDomNode): MiniDomElement {
  const area = elements(container, (el) => hasClass(el, FIX.classes.areaImprimivel))[0];
  assert.ok(area, "a área imprimível de remunerações existe");
  return area;
}

const textosDasCelulas = (root: MiniDomNode, tag: "th" | "td") => elements(root, (el) => el.localName === tag).map((el) => text(el));

function sequenciaImpressa(container: MiniDomNode): Elemento[] {
  const area = areaImprimivel(container);
  const titulo = elements(area, (el) => el.localName === "h1")[0];
  const secao = elements(area, (el) => hasClass(el, FIX.classes.secao))[0];
  const thead = elements(secao, (el) => el.localName === "thead")[0];
  const tbody = elements(secao, (el) => el.localName === "tbody")[0];
  const tfoot = elements(secao, (el) => el.localName === "tfoot")[0];
  assert.ok(titulo && secao && thead && tbody && tfoot, "título e tabela completa estão na folha");
  const carimbo = area.childNodes.filter((node): node is MiniDomElement => node.nodeType === 1)[1];
  assert.ok(carimbo, "carimbo é o segundo elemento da folha");
  const linhas = elements(tbody, (el) => el.localName === "tr");
  const total = elements(tfoot, (el) => el.localName === "tr")[0];
  return [
    { tipo: "titulo", texto: text(titulo) },
    { tipo: "carimbo", texto: text(carimbo).trim() },
    { tipo: "cabecalho", celulas: textosDasCelulas(thead, "th") },
    ...linhas.map((linha): Elemento => ({ tipo: "linha", celulas: textosDasCelulas(linha, "td") })),
    { tipo: "total", celulas: textosDasCelulas(total, "td") },
  ];
}

const clicar = async (el: MiniDomElement | undefined, nome: string) => {
  assert.ok(el, `elemento para clicar não encontrado: ${nome}`);
  const onClick = propsOf(el).onClick as (() => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick existe em ${nome}`);
  await act(async () => onClick());
};

test("T-imp-09 oráculo: fixture tem as 16 chaves obrigatórias, fonte aprovada e nenhum placeholder", () => {
  assert.deepEqual(Object.keys(FIX), [
    "documento", "decisao", "fonte", "relogioFixo", "modal", "classes", "css", "tipografia", "caso", "sequencia",
    "totalDeSecoes", "totalDeLinhas", "formatacao", "variantes", "areaOculta", "allowlist",
  ]);
  assert.match(FIX.fonte, /f3527fd4fc8c4d715261f64722638ebb14dfc222/);
  assert.match(FIX.formatacao.fonteUnica, /re-export de service-catalog\.adapter/);
  assert.doesNotMatch(fixtureText, /\bTODO\b|a preencher|\.\.\./i);
});

test("T-imp-09 sequência integral: título, carimbo, cabeçalho, linhas e total saem elemento a elemento e em ordem", async () => {
  const view = await mount(abreImpressao());
  const sequencia = sequenciaImpressa(view.container);
  assert.deepEqual(sequencia, FIX.sequencia, "cada elemento da tabela preserva texto e ordem do impresso aprovado");
  assert.equal(elements(areaImprimivel(view.container), (el) => hasClass(el, FIX.classes.secao)).length, FIX.totalDeSecoes);
  assert.equal(sequencia.filter((item) => item.tipo === "linha" || item.tipo === "total").length, FIX.totalDeLinhas);
  const dialogo = elements(view.container, (el) => el.getAttribute("role") === FIX.modal.papel)[0];
  assert.equal(dialogo?.getAttribute("aria-label"), FIX.modal.titulo);
  await view.unmount();
});

test("T-imp-09 formatação e variantes: datas, origens, moeda e liquidação vêm dos adapters reais", async () => {
  for (const campo of FIX.formatacao.campos) {
    let recebido: string;
    if (campo.funcao === "formatCommissionDate") recebido = formatCommissionDate(String(campo.entrada));
    else if (campo.funcao === "getCommissionSourceLabel") recebido = getCommissionSourceLabel(String(campo.entrada));
    else if (campo.funcao === "formatBRL") recebido = formatBRL(Number(campo.entrada));
    else if (campo.funcao === "getSettlementLabel(isCalculationSettled)") {
      recebido = getSettlementLabel(isCalculationSettled({ settledAt: campo.entrada === null ? null : String(campo.entrada) }));
    } else assert.fail(`função do adapter não reconhecida: ${campo.funcao}`);
    assert.equal(recebido, campo.saida, `${campo.rotulo} usa ${campo.funcao}`);
  }

  const view = await mount(abreImpressao());
  const linhas = sequenciaImpressa(view.container).filter((item): item is Extract<Elemento, { tipo: "linha" }> => item.tipo === "linha");
  for (const variante of FIX.variantes) {
    assert.equal(linhas[variante.indice]?.celulas[1], variante.origem, `${variante.nome}: origem`);
    assert.equal(linhas[variante.indice]?.celulas[3], variante.situacao, `${variante.nome}: situação`);
  }
  await view.unmount();
});

test("T-imp-09 relógio fixo: nenhum Date real alcança o carimbo", async () => {
  const view = await mount(abreImpressao());
  const carimbo = sequenciaImpressa(view.container)[1];
  assert.deepEqual(carimbo, {
    tipo: "carimbo",
    texto: `Período ${FIX.caso.periodLabel} · Impresso em ${formatCommissionDate(FIX.relogioFixo)}`,
  });
  await view.unmount();
});

test("T-imp-09 mecanismo: zero impressões antes do clique e exatamente uma depois de Imprimir", async () => {
  printCalls = 0;
  let fechamentos = 0;
  const view = await mount(abreImpressao(() => { fechamentos += 1; }));
  assert.equal(printCalls, 0, "renderizar não imprime");
  const botoes = elements(view.container, (el) => el.localName === "button");
  const porTexto = (rotulo: string) => botoes.find((botao) => text(botao).trim() === rotulo);
  await clicar(porTexto(FIX.areaOculta.botoes[1]), "Imprimir");
  assert.equal(printCalls, 1, "Imprimir chama window.print uma vez");
  assert.equal(fechamentos, 0, "Imprimir não fecha");
  await clicar(porTexto(FIX.areaOculta.botoes[0]), "Voltar");
  assert.equal(fechamentos, 1, "Voltar fecha");
  assert.equal(printCalls, 1, "Voltar não imprime");
  await view.unmount();
});

test("T-imp-09 folha: CSS verbatim, geometria atual e área de conferência oculta na impressão", async () => {
  const view = await mount(abreImpressao());
  const area = areaImprimivel(view.container);
  const estilo = elements(view.container, (el) => el.localName === "style")[0];
  assert.ok(estilo);
  for (const regra of FIX.css.regras) assert.ok(text(estilo).includes(regra), `CSS preservado: ${regra}`);
  const oculta = elements(view.container, (el) => hasClass(el, FIX.classes.areaOcultaNaImpressao))[0];
  assert.ok(text(oculta).includes(FIX.areaOculta.intro));
  assert.ok(!text(area).includes(FIX.areaOculta.intro));

  const titulo = elements(area, (el) => el.localName === "h1")[0];
  const tabela = elements(area, (el) => el.localName === "table")[0];
  const cabecalho = elements(area, (el) => el.localName === "thead")[0]?.childNodes.find((node) => node.nodeType === 1) as MiniDomElement;
  const linhas = elements(area, (el) => el.localName === "tbody")[0];
  const total = elements(area, (el) => el.localName === "tfoot")[0]?.childNodes.find((node) => node.nodeType === 1) as MiniDomElement;
  assert.deepEqual(titulo.style, FIX.tipografia.titulo);
  assert.deepEqual(area.childNodes.filter((node) => node.nodeType === 1)[1]?.style, FIX.tipografia.carimbo);
  assert.deepEqual(tabela.style, FIX.tipografia.tabela);
  assert.deepEqual(cabecalho.style, FIX.tipografia.cabecalho);
  for (const linha of elements(linhas, (el) => el.localName === "tr")) assert.deepEqual(linha.style, FIX.tipografia.linha);
  assert.deepEqual(total.style, FIX.tipografia.total);
  const cabecalhos = elements(cabecalho, (el) => el.localName === "th");
  // As células usam classe; a tipografia aprovada fica na folha de estilo do sistema.
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const regraDe = (classe: string) => {
    const corpo = css.match(new RegExp(`\\.${classe} \\{([^}]*)\\}`))?.[1] ?? "";
    return Object.fromEntries(corpo.split(";").map((linha) => linha.trim()).filter(Boolean).map((linha) => {
      const [nome, valor] = linha.split(/:\s*/);
      return [nome!.replace(/-(\w)/g, (_, letra: string) => letra.toUpperCase()), valor];
    }));
  };
  assert.ok(hasClass(cabecalhos[0], "remuneracao-impressao__celula"));
  assert.ok(hasClass(cabecalhos[2], "remuneracao-impressao__valor"));
  assert.deepEqual(regraDe("remuneracao-impressao__celula"), FIX.tipografia.celula);
  assert.deepEqual(regraDe("remuneracao-impressao__valor"), FIX.tipografia.celulaDireita);
  await view.unmount();
});

test("T-imp-09 allowlist: nenhum identificador técnico, tenant, token ou CNH aparece na folha", async () => {
  const view = await mount(abreImpressao());
  const impresso = text(areaImprimivel(view.container));
  for (const proibido of FIX.allowlist.nuncaNoImpresso) {
    assert.ok(!impresso.toLowerCase().includes(proibido.toLowerCase()), `a folha não expõe ${proibido}`);
  }
  assert.ok(impresso.includes(FIX.caso.professionalName), "o nome humano fictício aparece");
  await view.unmount();
});
