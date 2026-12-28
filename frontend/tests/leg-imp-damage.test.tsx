// B-LEG-IMPRESSOS-CONF F8 — T-imp-08: o impresso do dano (#271) como aprovado na EXCEÇÃO EXPRESSA (Q5 = A).
// Oráculo: `tests/fixtures/impressos/damage.json`, transcrito do impresso ATUAL. O sistema velho não tem contraparte:
// aqui NÃO se alega paridade com o legado. Dublês: relógio e fuso fixos, `window.print` contado. Dados fictícios.

process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { Damage } from "../src/modules/fleet/damages/damages.types";
import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

const dom = installMiniDom();

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

type Fixture = {
  relogioFixo: string;
  classes: { folha: string; foraDaFolha: string };
  css: { regras: string[] };
  caso: { damage: Damage; vehicleLabel: string; responsibleName: string };
  sequencia: string[];
  termoDeCiencia: string[];
  semResponsavel: { disposicao: string };
  allowlist: { nuncaNoImpresso: string[] };
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/damage.json", import.meta.url), "utf8")) as Fixture;

// O carimbo "Impresso em" é a única leitura de `new Date()` sem argumento no impresso.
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
const { PrintDamageModal } = await import("../src/modules/fleet/damages/components/PrintDamageModal");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Caso = { damage?: Partial<Damage>; responsibleName?: string | null; comTermo?: boolean; onClose?: () => void };

async function comImpresso({ damage, responsibleName, comTermo, onClose }: Caso, confere: (corpo: MiniDomNode) => Promise<void> | void) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () =>
    root.render(
      <PrintDamageModal
        damage={{ ...FIX.caso.damage, ...damage }}
        vehicleLabel={FIX.caso.vehicleLabel}
        responsibleName={responsibleName === undefined ? FIX.caso.responsibleName : responsibleName}
        initialIncludeStatement={comTermo}
        onClose={onClose ?? (() => {})}
      />,
    ),
  );
  await confere(dom.doc.body);
  await act(async () => root.unmount());
  dom.doc.body.removeChild(container);
}

const porClasse = (corpo: MiniDomNode, classe: string): MiniDomElement => {
  const achado = elements(corpo, (el) => hasClass(el, classe))[0];
  assert.ok(achado, classe);
  return achado;
};

/** Tudo o que sai no papel, texto a texto, na ordem do documento. */
function sequenciaImpressa(node: MiniDomNode): string[] {
  return node.childNodes.flatMap((child): string[] => {
    if (child.nodeType !== 1) return [];
    const temTextoProprio = child.childNodes.some((neto) => neto.nodeType === 3 && text(neto).trim() !== "");
    return temTextoProprio ? [text(child).replace(/[ \n]+/g, " ").trim()] : sequenciaImpressa(child);
  });
}

const impresso = (corpo: MiniDomNode) => sequenciaImpressa(porClasse(corpo, FIX.classes.folha));

test("T-imp-08 duas variantes: sem o termo de ciência e com ele, texto a texto", async () => {
  await comImpresso({}, (corpo) => assert.deepEqual(impresso(corpo), FIX.sequencia, "sem o termo (padrão)"));
  await comImpresso({ comTermo: true }, (corpo) =>
    assert.deepEqual(impresso(corpo), [...FIX.sequencia, ...FIX.termoDeCiencia], "o termo só acrescenta, no fim"),
  );
});

test("T-imp-08 sem responsável e sem desconto: a empresa absorve e as linhas do desconto não saem", async () => {
  await comImpresso({ responsibleName: null, damage: { statementDebit: null, disposition: null } as Partial<Damage> }, (corpo) => {
    const esperado = [...FIX.sequencia];
    esperado.splice(esperado.indexOf("Desconto do profissional:"), 4);
    esperado[esperado.length - 1] = FIX.semResponsavel.disposicao;
    assert.deepEqual(impresso(corpo), esperado);
  });
});

test("T-imp-08 allowlist: a análise interna e os ids nunca chegam ao papel, com ou sem o termo", async () => {
  for (const comTermo of [false, true]) {
    await comImpresso({ comTermo }, (corpo) => {
      const papel = impresso(corpo).join("\n").toLowerCase();
      for (const proibido of FIX.allowlist.nuncaNoImpresso) {
        assert.ok(!papel.includes(proibido.toLowerCase()), `o impresso do dano não expõe "${proibido}"`);
      }
    });
  }
});

test("T-imp-08 mecanismo: Imprimir chama window.print uma vez, Voltar só fecha, e os controles ficam fora do papel", async () => {
  printCalls = 0;
  let fechamentos = 0;
  await comImpresso({ onClose: () => { fechamentos += 1; } }, async (corpo) => {
    const fora = porClasse(corpo, FIX.classes.foraDaFolha);
    const clicar = async (nome: string) => {
      const botao = elements(fora, (el) => el.localName === "button" && text(el).trim() === nome)[0];
      assert.ok(botao, `botão "${nome}"`);
      await act(async () => (propsOf(botao).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
    };
    await clicar("Imprimir");
    assert.deepEqual([printCalls, fechamentos], [1, 0]);
    await clicar("Voltar");
    assert.deepEqual([printCalls, fechamentos], [1, 1]);
    assert.equal(elements(porClasse(corpo, FIX.classes.folha), (el) => ["button", "input"].includes(el.localName)).length, 0);
    const estilo = elements(corpo, (el) => el.localName === "style").map((el) => text(el)).join("\n");
    for (const regra of FIX.css.regras) assert.ok(estilo.includes(regra), `regra de impressão preservada: ${regra}`);
  });
});
