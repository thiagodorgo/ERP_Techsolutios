// B-LEG-IMPRESSOS-CONF F7 — T-imp-07: o impresso da multa (#268) exatamente como aprovado na EXCEÇÃO EXPRESSA (Q5 = A).
// Oráculo: `tests/fixtures/impressos/fine.json`, transcrito do impresso ATUAL da main (589b33c2). O sistema velho não tem
// contraparte para a multa do ERP, então aqui NÃO se alega paridade com o legado: a fixture prende o alvo aprovado —
// sequência integral (título, carimbo, 4 seções, rótulos, valores e ordem), formatação pela fonte única do módulo,
// variantes de disposição/campos ausentes, allowlist (o responsável sai só como nome; nunca CNH, id técnico ou tenant)
// e as regras de `@media print` que fazem a folha sair inteira.
// Dublês: relógio fixo (o carimbo "Impressa em") e `window.print` contado. Dados fictícios (repositório público).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { Fine } from "../src/modules/fleet/fines/fines.types";
import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

// ================================================ Oráculo (fixture) ================================================

type Linha = { rotulo: string; valor: string };
type Elemento = { tipo: "titulo" | "carimbo" | "secao"; texto?: string; titulo?: string; linhas?: Linha[] };
type Variante = { nome: string; fine: Partial<Fine>; responsibleName: string | null; linhas: Record<string, string> };
type CampoFormatado = { rotulo: string; funcao: string; entrada: string | number; saida: string; prefixo?: string };
type Fixture = {
  relogioFixo: string;
  modal: { titulo: string; papel: string };
  classes: { areaImprimivel: string; areaOcultaNaImpressao: string; secao: string };
  css: { regras: string[] };
  tipografia: {
    nota: string;
    titulo: Record<string, string>;
    carimbo: Record<string, string>;
    secao: Record<string, string>;
    tituloDeSecao: Record<string, string>;
    linha: Record<string, string>;
    rotulo: Record<string, string>;
    valor: Record<string, string>;
  };
  caso: { fine: Fine; vehicleLabel: string; responsibleName: string };
  sequencia: Elemento[];
  totalDeSecoes: number;
  totalDeLinhas: number;
  formatacao: { fonteUnica: string; campos: CampoFormatado[] };
  variantes: Variante[];
  areaOculta: { descricao: string; intro: string; botoes: string[] };
  allowlist: { regra: string; nuncaNoImpresso: string[] };
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/fine.json", import.meta.url), "utf8")) as Fixture;

// Relógio fixo (padrão do repo em `plat-org-complemento.smoke.test.tsx`): o carimbo "Impressa em" é a única leitura de
// `new Date()` sem argumento no impresso — sem fixar o instante, o teste viraria à meia-noite UTC.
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
const { PrintFineModal } = await import("../src/modules/fleet/fines/components/PrintFineModal");
const { formatFineDate, formatPontos, formatValor, getFineStatusLabel } = await import("../src/modules/fleet/fines/fines.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const filhosElemento = (node: MiniDomNode): MiniDomElement[] =>
  node.childNodes.filter((child): child is MiniDomElement => child.nodeType === 1);

function areaImprimivel(container: MiniDomNode): MiniDomElement {
  const area = elements(container, (el) => hasClass(el, FIX.classes.areaImprimivel))[0];
  assert.ok(area, "a área imprimível (.fine-print-root) está no documento");
  return area;
}

/** A sequência integral do que sai no papel, lida do DOM na ordem em que o componente a desenha. */
function sequenciaImpressa(container: MiniDomNode): Elemento[] {
  const sequencia: Elemento[] = [];
  for (const el of filhosElemento(areaImprimivel(container))) {
    if (el.localName === "h1") {
      sequencia.push({ tipo: "titulo", texto: text(el) });
      continue;
    }
    if (el.localName === "section") {
      const [cabecalho, ...linhas] = filhosElemento(el);
      assert.equal(cabecalho?.localName, "h2", "toda seção do impresso abre com o título h2");
      sequencia.push({
        tipo: "secao",
        titulo: text(cabecalho),
        linhas: linhas.map((linha) => {
          const celulas = filhosElemento(linha).map((celula) => text(celula));
          assert.equal(celulas.length, 2, "cada linha do impresso tem rótulo + valor");
          return { rotulo: celulas[0].replace(/:$/, ""), valor: celulas[1] };
        }),
      });
      continue;
    }
    sequencia.push({ tipo: "carimbo", texto: text(el) });
  }
  return sequencia;
}

function linhasPorRotulo(sequencia: Elemento[]): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const elemento of sequencia) for (const linha of elemento.linhas ?? []) mapa.set(linha.rotulo, linha.valor);
  return mapa;
}

const titulosDasSecoes = (sequencia: Elemento[]): (string | undefined)[] =>
  sequencia.filter((elemento) => elemento.tipo === "secao").map((elemento) => elemento.titulo);

function fineDoCaso(overrides: Partial<Fine> = {}): Fine {
  return { ...FIX.caso.fine, ...overrides };
}

function abreImpressao(fine: Fine, responsibleName: string | null, onClose: () => void = () => {}): React.ReactElement {
  return h(PrintFineModal, { fine, vehicleLabel: FIX.caso.vehicleLabel, responsibleName, onClose });
}

const clicar = async (el: MiniDomElement | undefined, oQue: string) => {
  assert.ok(el, `elemento para clicar não encontrado: ${oQue}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.ok(typeof onClick === "function", `onClick ausente em ${oQue}`);
  await act(async () => {
    onClick({ preventDefault() {}, stopPropagation() {} });
  });
};

// ============================ T-imp-07 sequência integral (exceção expressa aprovada) ============================

test("T-imp-07 sequência integral: título, carimbo e as 4 seções com títulos, rótulos, valores e ordem do impresso aprovado", async () => {
  const view = await mount(abreImpressao(fineDoCaso(), FIX.caso.responsibleName));
  const sequencia = sequenciaImpressa(view.container);

  assert.deepEqual(sequencia, FIX.sequencia, "campo a campo e na ordem: o impresso é o alvo aprovado (Q5 = A)");
  assert.equal(
    elements(view.container, (el) => hasClass(el, FIX.classes.secao)).length,
    FIX.totalDeSecoes,
    "número de seções imprimíveis",
  );
  assert.equal(
    sequencia.reduce((total, elemento) => total + (elemento.linhas?.length ?? 0), 0),
    FIX.totalDeLinhas,
    "número de linhas imprimíveis",
  );

  const dialogo = elements(view.container, (el) => el.getAttribute("role") === FIX.modal.papel)[0];
  assert.equal(dialogo?.getAttribute("aria-label"), FIX.modal.titulo, "título do modal que abre a impressão");

  await view.unmount();
});

// ================================== T-imp-07 formatação pela fonte única do módulo ==================================

test("T-imp-07 formatação: data, moeda, pontos e situação vêm do fines.adapter — o impresso não formata por conta própria", async () => {
  const formatadores: Record<string, (entrada: string | number) => string> = {
    formatFineDate: (entrada) => formatFineDate(String(entrada)),
    formatValor: (entrada) => formatValor(Number(entrada)),
    formatPontos: (entrada) => formatPontos(Number(entrada)),
    getFineStatusLabel: (entrada) => getFineStatusLabel(String(entrada) as Fine["status"]),
  };
  for (const campo of FIX.formatacao.campos) {
    const formatador = formatadores[campo.funcao];
    assert.equal(typeof formatador, "function", `a fixture cita uma função real do módulo: ${campo.funcao}`);
    assert.equal(formatador(campo.entrada), campo.saida, `${campo.funcao}(${campo.entrada}) — ${campo.rotulo}`);
  }

  const fine = fineDoCaso();
  const view = await mount(abreImpressao(fine, FIX.caso.responsibleName));
  const sequencia = sequenciaImpressa(view.container);
  const mapa = linhasPorRotulo(sequencia);
  for (const campo of FIX.formatacao.campos) {
    if (campo.prefixo === undefined) {
      assert.equal(mapa.get(campo.rotulo), campo.saida, `o impresso mostra "${campo.rotulo}" já formatado`);
    }
  }

  const carimbo = FIX.formatacao.campos.find((campo) => campo.prefixo !== undefined);
  assert.ok(carimbo, "a fixture declara o carimbo de impressão");
  assert.equal(sequencia[1]?.texto, `${carimbo.prefixo} ${carimbo.saida}`, "carimbo com a data de hoje (relógio fixo)");

  await view.unmount();
});

// ==================================== T-imp-07 variantes (nada é fabricado) ====================================

test("T-imp-07 variantes: disposição do condutor e campos ausentes saem como a fixture aprova, sem mudar as seções", async () => {
  const secoesAprovadas = titulosDasSecoes(FIX.sequencia);
  for (const variante of FIX.variantes) {
    const view = await mount(abreImpressao(fineDoCaso(variante.fine), variante.responsibleName));
    const sequencia = sequenciaImpressa(view.container);
    const mapa = linhasPorRotulo(sequencia);
    for (const [rotulo, valor] of Object.entries(variante.linhas)) {
      assert.equal(mapa.get(rotulo), valor, `variante "${variante.nome}" — linha "${rotulo}"`);
    }
    assert.deepEqual(titulosDasSecoes(sequencia), secoesAprovadas, `variante "${variante.nome}" — seções na mesma ordem`);
    assert.equal(mapa.size, FIX.totalDeLinhas, `variante "${variante.nome}" — nenhuma linha some ou nasce`);
    await view.unmount();
  }
});

// ====================================== T-imp-07 allowlist do impresso ======================================

test("T-imp-07 allowlist: o responsável sai só como nome; nenhum id técnico, tenant ou CNH chega ao papel", async () => {
  const view = await mount(abreImpressao(fineDoCaso(), FIX.caso.responsibleName));
  const impresso = text(areaImprimivel(view.container));

  for (const proibido of FIX.allowlist.nuncaNoImpresso) {
    assert.ok(!impresso.toLowerCase().includes(proibido.toLowerCase()), `o impresso não expõe "${proibido}"`);
  }
  assert.ok(impresso.includes(FIX.caso.responsibleName), "o condutor responsável aparece pelo nome (rótulo humano)");
  assert.equal(linhasPorRotulo(sequenciaImpressa(view.container)).get("Responsável"), FIX.caso.responsibleName);

  await view.unmount();
});

// ================================ T-imp-07 mecanismo e regras de @media print ================================

test("T-imp-07 mecanismo: Imprimir chama window.print uma vez, Voltar só fecha, e o @media print mantém a folha inteira", async () => {
  printCalls = 0;
  let fechamentos = 0;
  const view = await mount(abreImpressao(fineDoCaso(), FIX.caso.responsibleName, () => { fechamentos += 1; }));

  const botoes = elements(view.container, (el) => el.localName === "button");
  const porTexto = (rotulo: string) => botoes.find((botao) => text(botao).trim() === rotulo);
  await clicar(porTexto(FIX.areaOculta.botoes[1]), "botão Imprimir");
  assert.equal(printCalls, 1, "Imprimir dispara exatamente uma impressão");
  assert.equal(fechamentos, 0, "imprimir não fecha o modal");

  await clicar(porTexto(FIX.areaOculta.botoes[0]), "botão Voltar");
  assert.equal(fechamentos, 1, "Voltar devolve ao cadastro");
  assert.equal(printCalls, 1, "Voltar não imprime");

  const oculta = elements(view.container, (el) => hasClass(el, FIX.classes.areaOcultaNaImpressao))[0];
  assert.ok(oculta, "a área de conferência existe e fica fora da folha");
  assert.ok(text(oculta).includes(FIX.areaOculta.intro), "texto de conferência na tela");
  assert.ok(!text(areaImprimivel(view.container)).includes(FIX.areaOculta.intro), "a intro não sai no papel");

  const estilo = elements(view.container, (el) => el.localName === "style")[0];
  assert.ok(estilo, "o CSS de impressão é declarado pelo próprio impresso");
  for (const regra of FIX.css.regras) {
    assert.ok(text(estilo).includes(regra), `regra de impressão preservada: ${regra}`);
  }

  await view.unmount();
});

// ============================== T-imp-07 disposição e corpo da folha (geometria) ==============================

test("T-imp-07 disposição: corpo, espaço entre seções e a coluna do rótulo são os medidos no impresso aprovado", async () => {
  const view = await mount(abreImpressao(fineDoCaso(), FIX.caso.responsibleName));
  const [titulo, carimbo, ...secoes] = filhosElemento(areaImprimivel(view.container));

  assert.deepEqual(titulo.style, FIX.tipografia.titulo, "corpo do título do impresso");
  assert.deepEqual(carimbo.style, FIX.tipografia.carimbo, "corpo e espaço do carimbo de impressão");
  assert.equal(secoes.length, FIX.totalDeSecoes, "as seções da folha");

  for (const secao of secoes) {
    assert.deepEqual(secao.style, FIX.tipografia.secao, "espaço entre seções");
    const [tituloDaSecao, ...linhas] = filhosElemento(secao);
    assert.deepEqual(tituloDaSecao.style, FIX.tipografia.tituloDeSecao, "corpo do título de seção");
    for (const linha of linhas) {
      assert.deepEqual(linha.style, FIX.tipografia.linha, "corpo e disposição da linha (rótulo + valor na mesma linha)");
      const [rotulo, valor] = filhosElemento(linha);
      assert.deepEqual(rotulo.style, FIX.tipografia.rotulo, "rótulo em negrito com coluna fixa");
      assert.deepEqual(valor.style, FIX.tipografia.valor, "o valor não carrega estilo próprio");
    }
  }

  await view.unmount();
});
