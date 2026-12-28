// B-LEG-IMPRESSOS-CONF F6 — T-imp-06: o impresso da manutenção (#267) exatamente como aprovado na EXCEÇÃO EXPRESSA (Q5 = A).
// Oráculo: `tests/fixtures/impressos/maintenance.json`, transcrito do impresso ATUAL. O sistema velho não tem contraparte
// para a ordem de manutenção, então aqui NÃO se alega paridade com o legado: a fixture prende o alvo aprovado — sequência
// integral (título, carimbo, informações gerais, itens e totais), variantes, allowlist, geometria e mecanismo de impressão.
// Dublês: relógio fixo, fuso fixo e `window.print` contado. Dados fictícios (repositório público).

process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type {
  MaintenanceOrder,
  MaintenanceOrderItem,
  MaintenanceOrderTotals,
} from "../src/modules/fleet/maintenance/maintenance-orders.types";
import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

const dom = installMiniDom();

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

// ================================================ Oráculo (fixture) ================================================

type Elemento =
  | { tipo: "titulo" | "carimbo"; texto: string }
  | { tipo: "secao"; titulo: string; cabecalho?: string[]; linhas: string[][]; totais?: string[][] };
type Estilo = Record<string, string>;
type Fixture = {
  relogioFixo: string;
  modal: { titulo: string; papel: string };
  classes: { areaImprimivel: string; areaOcultaNaImpressao: string; secao: string };
  css: { regras: string[] };
  tipografia: {
    titulo: Estilo;
    carimbo: Estilo;
    secao: Estilo;
    tituloDeSecao: Estilo;
    linha: Estilo;
    rotulo: Estilo;
    tabela: Estilo;
    colunasADireita: number[];
  };
  caso: { vehicleLabel: string; order: MaintenanceOrder; items: MaintenanceOrderItem[]; totals: MaintenanceOrderTotals };
  sequencia: Elemento[];
  variantes: { nome: string; order: Partial<MaintenanceOrder>; linhas: string[][] }[];
  semItens: string;
  areaOculta: { intro: string; botoes: string[] };
  allowlist: { nuncaNoImpresso: string[] };
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/maintenance.json", import.meta.url), "utf8")) as Fixture;

// O carimbo "Impressa em" é a única leitura de `new Date()` sem argumento no impresso.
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
const { PrintMaintenanceOrderModal } = await import("../src/modules/fleet/maintenance/components/PrintMaintenanceOrderModal");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Caso = { order?: Partial<MaintenanceOrder>; items?: MaintenanceOrderItem[]; totals?: MaintenanceOrderTotals; onClose?: () => void };

async function abreImpressao({ order, items, totals, onClose }: Caso = {}) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <PrintMaintenanceOrderModal
        order={{ ...FIX.caso.order, ...order }}
        items={items ?? FIX.caso.items}
        totals={totals ?? FIX.caso.totals}
        vehicleLabel={FIX.caso.vehicleLabel}
        onClose={onClose ?? (() => {})}
      />,
    );
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const filhos = (node: MiniDomNode): MiniDomElement[] =>
  node.childNodes.filter((child): child is MiniDomElement => child.nodeType === 1);
const porTag = (node: MiniDomNode, tag: string): MiniDomElement[] => elements(node, (el) => el.localName === tag);
const celulas = (linha: MiniDomElement): string[] => filhos(linha).map((celula) => text(celula));

function areaImprimivel(container: MiniDomNode): MiniDomElement {
  const area = elements(container, (el) => hasClass(el, FIX.classes.areaImprimivel))[0];
  assert.ok(area, "a área imprimível está no documento");
  return area;
}

/** A sequência integral do que sai no papel, lida do DOM na ordem em que o componente a desenha. */
function sequenciaImpressa(container: MiniDomNode): Elemento[] {
  return filhos(areaImprimivel(container)).map((el): Elemento => {
    if (el.localName === "h1") return { tipo: "titulo", texto: text(el) };
    if (el.localName !== "section") return { tipo: "carimbo", texto: text(el) };
    const [titulo, ...corpo] = filhos(el);
    assert.equal(titulo?.localName, "h2", "toda seção do impresso abre com o título");
    const tabela = corpo.find((filho) => filho.localName === "table");
    if (!tabela) return { tipo: "secao", titulo: text(titulo), linhas: corpo.map((linha) => (filhos(linha).length ? celulas(linha) : [text(linha)])) };
    assert.equal(corpo.length, 1, "a seção de itens só tem a tabela");
    const [cabeca, itens, rodape] = filhos(tabela);
    return {
      tipo: "secao",
      titulo: text(titulo),
      cabecalho: celulas(filhos(cabeca)[0]),
      linhas: filhos(itens).map(celulas),
      totais: filhos(rodape).map(celulas),
    };
  });
}

const secao = (sequencia: Elemento[], indice: number) => {
  const achada = sequencia.filter((el) => el.tipo === "secao")[indice];
  assert.ok(achada && achada.tipo === "secao");
  return achada;
};

async function clicar(container: MiniDomNode, rotulo: string) {
  const botao = porTag(container, "button").find((el) => text(el).trim() === rotulo);
  assert.ok(botao, `botão "${rotulo}"`);
  const onClick = propsOf(botao).onClick as (event: unknown) => void;
  await act(async () => onClick({ preventDefault() {}, stopPropagation() {} }));
}

function assertEstilo(el: MiniDomElement, esperado: Estilo, oQue: string) {
  assert.deepEqual({ ...el.style }, esperado, oQue);
}

// ============================ T-imp-06 sequência integral (exceção expressa aprovada) ============================

test("T-imp-06 sequência integral: título, carimbo, informações gerais, itens e totais do impresso aprovado, na ordem", async () => {
  const view = await abreImpressao();
  assert.deepEqual(sequenciaImpressa(view.container), FIX.sequencia, "campo a campo e na ordem (Q5 = A)");
  const dialogo = elements(view.container, (el) => el.getAttribute("role") === FIX.modal.papel)[0];
  assert.equal(dialogo?.getAttribute("aria-label"), FIX.modal.titulo, "título do modal que abre a impressão");
  await view.unmount();
});

// ================================================ T-imp-06 variantes ================================================

test("T-imp-06 variantes: situação, datas ausentes, fornecedor e descrição saem como a fixture aprova", async () => {
  for (const variante of FIX.variantes) {
    const view = await abreImpressao({ order: variante.order });
    const sequencia = sequenciaImpressa(view.container);
    assert.deepEqual(secao(sequencia, 0).linhas, variante.linhas, `variante "${variante.nome}"`);
    assert.deepEqual(secao(sequencia, 1), FIX.sequencia[3], `variante "${variante.nome}" — os itens não mudam`);
    await view.unmount();
  }
});

test("T-imp-06 sem itens: a folha diz que não há item e não imprime tabela nem total zerado", async () => {
  const view = await abreImpressao({ items: [], totals: { totalServices: 0, totalProducts: 0, total: 0, itemCount: 0 } });
  assert.deepEqual(secao(sequenciaImpressa(view.container), 1), { tipo: "secao", titulo: "Itens", linhas: [[FIX.semItens]] });
  assert.equal(porTag(areaImprimivel(view.container), "table").length, 0);
  await view.unmount();
});

test("T-imp-06 dinheiro: os totais do papel são os que o servidor mandou, nunca uma soma feita na tela", async () => {
  const totals = { totalServices: 11, totalProducts: 22, total: 99, itemCount: 3 };
  const view = await abreImpressao({ totals });
  assert.deepEqual(secao(sequenciaImpressa(view.container), 1).totais, [
    ["Total Serviços", "R$\u00a011,00"],
    ["Total Produtos", "R$\u00a022,00"],
    ["Total", "R$\u00a099,00"],
  ]);
  await view.unmount();
});

// ====================================== T-imp-06 allowlist do impresso ======================================

test("T-imp-06 allowlist: nenhum id técnico, autor, organização ou observação interna chega ao papel", async () => {
  const view = await abreImpressao();
  const impresso = text(areaImprimivel(view.container)).toLowerCase();
  for (const proibido of FIX.allowlist.nuncaNoImpresso) {
    assert.ok(!impresso.includes(proibido.toLowerCase()), `o impresso não expõe "${proibido}"`);
  }
  await view.unmount();
});

// ================================ T-imp-06 mecanismo e regras de @media print ================================

test("T-imp-06 mecanismo: Imprimir chama window.print uma vez, Voltar só fecha, e o @media print mantém a folha inteira", async () => {
  printCalls = 0;
  let fechamentos = 0;
  const view = await abreImpressao({ onClose: () => { fechamentos += 1; } });
  const [voltar, imprimir] = FIX.areaOculta.botoes;

  await clicar(view.container, imprimir);
  assert.deepEqual([printCalls, fechamentos], [1, 0], "Imprimir dispara uma impressão e não fecha");
  await clicar(view.container, voltar);
  assert.deepEqual([printCalls, fechamentos], [1, 1], "Voltar fecha e não imprime");

  const oculta = elements(view.container, (el) => hasClass(el, FIX.classes.areaOcultaNaImpressao))[0];
  assert.ok(oculta && text(oculta).includes(FIX.areaOculta.intro), "a conferência aparece na tela");
  assert.ok(!text(areaImprimivel(view.container)).includes(FIX.areaOculta.intro), "e não sai no papel");

  const estilo = text(porTag(view.container, "style")[0]);
  for (const regra of FIX.css.regras) assert.ok(estilo.includes(regra), `regra de impressão preservada: ${regra}`);
  await view.unmount();
});

// ============================== T-imp-06 disposição e corpo da folha (geometria) ==============================

test("T-imp-06 disposição: corpos, espaços, coluna do rótulo e números à direita são os do impresso aprovado", async () => {
  const view = await abreImpressao();
  const [titulo, carimbo, gerais, itens] = filhos(areaImprimivel(view.container));
  const { tipografia } = FIX;

  assertEstilo(titulo, tipografia.titulo, "título da folha");
  assertEstilo(carimbo, tipografia.carimbo, "carimbo de impressão");
  for (const bloco of [gerais, itens]) {
    assert.ok(hasClass(bloco, FIX.classes.secao), "a seção não quebra no meio da página");
    assertEstilo(bloco, tipografia.secao, "espaço entre seções");
    assertEstilo(filhos(bloco)[0], tipografia.tituloDeSecao, "título de seção");
  }
  for (const linha of filhos(gerais).slice(1)) {
    assertEstilo(linha, tipografia.linha, "linha com rótulo e valor");
    assertEstilo(filhos(linha)[0], tipografia.rotulo, "rótulo em negrito com coluna fixa");
  }
  const tabela = porTag(itens, "table")[0];
  assertEstilo(tabela, tipografia.tabela, "tabela na largura da folha");
  for (const linha of [...filhos(filhos(tabela)[0]), ...filhos(filhos(tabela)[1])]) {
    const aDireita = filhos(linha).flatMap((celula, indice) => (celula.style.textAlign === "right" ? [indice] : []));
    assert.deepEqual(aDireita, tipografia.colunasADireita, "quantidade e valores à direita");
  }
  await view.unmount();
});
