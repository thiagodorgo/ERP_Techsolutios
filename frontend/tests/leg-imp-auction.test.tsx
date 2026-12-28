// B-LEG-IMPRESSOS-CONF F4 — T-imp-04: o comprovante de liquidação do leilão (#300) como aprovado na EXCEÇÃO EXPRESSA (Q4 = A).
// Oráculo: `tests/fixtures/impressos/auction.json`, transcrito do impresso ATUAL. O sistema velho não tem comprovante
// financeiro do leilão: aqui NÃO se alega paridade com o legado, e os dois termos do veículo leiloado são outros documentos.
// Dublês: fuso fixo e `window.print` contado. Dados fictícios (repositório público).

process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { ProcessDetail } from "../src/modules/patios/processes/processes.types";
import type { CertameResult, SettlementAllocationDto, SettlementDto } from "../src/modules/patios/settlement/settlement.types";
import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

const dom = installMiniDom();

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

type Fixture = {
  titulo: string;
  classes: { folha: string; foraDaFolha: string };
  css: { regras: string[] };
  caso: { process: ProcessDetail; settlement: SettlementDto; allocations: SettlementAllocationDto[]; certame: CertameResult };
  sequencia: string[];
  desfechos: { nome: string; settlement: Partial<SettlementDto>; subtitulo: string; fim: string[] }[];
  insuficiente: { settlement: Partial<SettlementDto>; aviso: string };
  entradaCorrigida: { process: Partial<ProcessDetail>; rotulo: string; valor: string };
  allowlist: { nuncaNoImpresso: string[] };
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/auction.json", import.meta.url), "utf8")) as Fixture;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ComprovanteLeilao } = await import("../src/modules/patios/settlement/components/ComprovanteLeilao");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Caso = {
  process?: Partial<ProcessDetail>;
  settlement?: Partial<SettlementDto>;
  certame?: CertameResult | null;
  onClose?: () => void;
};

async function abreComprovante({ process: processo, settlement, certame, onClose }: Caso = {}) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <ComprovanteLeilao
        process={{ ...FIX.caso.process, ...processo }}
        settlement={{ ...FIX.caso.settlement, ...settlement }}
        allocations={FIX.caso.allocations}
        certame={certame === undefined ? FIX.caso.certame : certame}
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

function folha(container: MiniDomNode): MiniDomElement {
  const area = elements(container, (el) => hasClass(el, FIX.classes.folha))[0];
  assert.ok(area, "a folha do comprovante está no documento");
  return area;
}

/** Tudo o que sai no papel, texto a texto, na ordem do documento (o que é só da tela fica de fora). */
function sequenciaImpressa(node: MiniDomNode): string[] {
  return node.childNodes.flatMap((child): string[] => {
    if (child.nodeType !== 1) return [];
    const el = child as MiniDomElement;
    if (hasClass(el, FIX.classes.foraDaFolha)) return [];
    const temTextoProprio = el.childNodes.some((neto) => neto.nodeType === 3 && text(neto).trim() !== "");
    return temTextoProprio ? [text(el).replace(/[ \n]+/g, " ").trim()] : sequenciaImpressa(el);
  });
}

async function clicar(container: MiniDomNode, nome: string) {
  const botao = elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === nome)[0];
  assert.ok(botao, `botão "${nome}"`);
  const onClick = propsOf(botao).onClick as (event: unknown) => void;
  await act(async () => onClick({ preventDefault() {}, stopPropagation() {} }));
}

test("T-imp-04 sequência integral: identificação, certame, cascata na ordem legal e saldo, texto a texto", async () => {
  const view = await abreComprovante();
  assert.deepEqual(sequenciaImpressa(folha(view.container)), FIX.sequencia, "campo a campo e na ordem (Q4 = A)");
  assert.equal(folha(view.container).getAttribute("aria-label"), FIX.titulo);
  await view.unmount();
});

test("T-imp-04 desfechos: saldo retirado e saldo revertido mudam só o subtítulo, a situação e a linha do saldo", async () => {
  for (const desfecho of FIX.desfechos) {
    const view = await abreComprovante({ settlement: desfecho.settlement });
    const esperado = [...FIX.sequencia];
    esperado[1] = desfecho.subtitulo;
    esperado[esperado.indexOf("Rodada 2ª") - 1] = desfecho.settlement.statusLabel ?? "";
    esperado.splice(-3, 3, ...desfecho.fim);
    assert.deepEqual(sequenciaImpressa(folha(view.container)), esperado, desfecho.nome);
    await view.unmount();
  }
});

test("T-imp-04 variantes: sem rodada e sem certame sai travessão; entrada corrigida ganha a sua linha; arremate insuficiente avisa", async () => {
  const campo = (sequencia: string[], rotulo: string) => sequencia[sequencia.indexOf(rotulo) + 1];

  const semCertame = await abreComprovante({ settlement: { soldRound: null }, certame: null });
  const seq = sequenciaImpressa(folha(semCertame.container));
  for (const rotulo of ["Rodada da venda", "Arrematante", "Nota do leilão (art. 34)"]) assert.equal(campo(seq, rotulo), "—", rotulo);
  await semCertame.unmount();

  const corrigida = await abreComprovante({ process: FIX.entradaCorrigida.process });
  assert.equal(campo(sequenciaImpressa(folha(corrigida.container)), FIX.entradaCorrigida.rotulo), FIX.entradaCorrigida.valor);
  await corrigida.unmount();

  const insuficiente = await abreComprovante({ settlement: FIX.insuficiente.settlement });
  const textos = sequenciaImpressa(folha(insuficiente.container));
  assert.equal(textos[textos.lastIndexOf("Saldo ao proprietário") - 1], FIX.insuficiente.aviso, "o aviso vem logo antes do saldo");
  await insuficiente.unmount();
});

test("T-imp-04 dinheiro: a soma e o saldo do papel são os do servidor, nunca uma conta feita na tela", async () => {
  const view = await abreComprovante({ settlement: { hammerAmount: "7777.77", ownerBalanceAmount: "11.11" } });
  const seq = sequenciaImpressa(folha(view.container));
  assert.equal(seq[seq.indexOf("Valor arrematado") + 1], "R$\u00a07.777,77");
  assert.equal(seq[seq.indexOf("Σ das alocações = arremate") + 2], "R$\u00a07.777,77");
  assert.equal(seq.at(-1), "R$\u00a011,11");
  await view.unmount();
});

test("T-imp-04 allowlist: nenhum id, organização, recebedor ou termo técnico chega ao papel", async () => {
  const view = await abreComprovante({ settlement: FIX.desfechos[0].settlement });
  const impresso = sequenciaImpressa(folha(view.container)).join("\n").toLowerCase();
  for (const proibido of FIX.allowlist.nuncaNoImpresso) {
    assert.ok(!impresso.includes(proibido.toLowerCase()), `o comprovante não expõe "${proibido}"`);
  }
  await view.unmount();
});

test("T-imp-04 mecanismo: Imprimir chama window.print uma vez, Fechar só fecha, e os botões ficam fora do papel", async () => {
  printCalls = 0;
  let fechamentos = 0;
  const view = await abreComprovante({ onClose: () => { fechamentos += 1; } });
  await clicar(view.container, "Imprimir ou salvar em PDF");
  assert.deepEqual([printCalls, fechamentos], [1, 0]);
  await clicar(view.container, "Fechar comprovante");
  assert.deepEqual([printCalls, fechamentos], [1, 1]);

  const foraDaFolha = elements(view.container, (el) => hasClass(el, FIX.classes.foraDaFolha));
  assert.equal(foraDaFolha.length, 1);
  assert.equal(elements(foraDaFolha[0], (el) => el.localName === "button").length, 2, "os dois botões são só da tela");
  assert.equal(elements(view.container, (el) => el.localName === "button").length, 2, "não há outro botão na folha");

  const estilo = text(elements(view.container, (el) => el.localName === "style")[0]);
  for (const regra of FIX.css.regras) assert.ok(estilo.includes(regra), `regra de impressão preservada: ${regra}`);
  const janela = folha(view.container).parentNode as MiniDomElement;
  assert.ok(hasClass(janela, "comprovante-leilao-overlay"), "a janela solta no papel: sem isto, só a primeira folha imprime");
  await view.unmount();
});
