// B-LEG-IMPRESSOS-CONF F3 — T-imp-03: o dossiê do veículo (#334) como aprovado na EXCEÇÃO EXPRESSA (Q3 = A).
// Oráculo: `tests/fixtures/impressos/dossie.json`, transcrito do impresso ATUAL. O sistema velho não tem dossiê único:
// aqui NÃO se alega paridade com o legado. Dados fictícios (repositório público).

process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { ComponentProps } from "react";

import type { DossiePrintDocument as Documento } from "../src/modules/patios/processes/components/DossiePrintDocument";
import { elements, hasClass, installMiniDom, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

const dom = installMiniDom();

type Props = ComponentProps<typeof Documento>;
type Fixture = {
  classes: { documento: string };
  caso: Props;
  sequencia: string[];
  tabelas: string[];
  encargosPorPaginaNaTela: number;
  css: { arquivo: string; regras: { seletor: string; declaracoes: string[] }[] };
  allowlist: { nuncaNoImpresso: string[] };
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/dossie.json", import.meta.url), "utf8")) as Fixture;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { DossiePrintDocument } = await import("../src/modules/patios/processes/components/DossiePrintDocument");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function comDocumento(extra: Partial<Props>, confere: (documento: MiniDomElement) => void) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(<DossiePrintDocument {...FIX.caso} {...extra} />));
  const documento = elements(container, (el) => hasClass(el, FIX.classes.documento))[0];
  assert.ok(documento, "o dossiê impresso está no documento");
  confere(documento);
  await act(async () => root.unmount());
  dom.doc.body.removeChild(container);
}

/** Tudo o que sai no papel, texto a texto, na ordem do documento. */
function sequenciaImpressa(node: MiniDomNode): string[] {
  return node.childNodes.flatMap((child): string[] => {
    if (child.nodeType !== 1) return [];
    const temTextoProprio = child.childNodes.some((neto) => neto.nodeType === 3 && text(neto).trim() !== "");
    return temTextoProprio ? [text(child).replace(/[ \n]+/g, " ").trim()] : sequenciaImpressa(child);
  });
}

test("T-imp-03 sequência integral: cabeçalho, identificação, vistoria, integridade, linha do tempo, checklist, histórico e débitos", async () => {
  await comDocumento({}, (documento) => {
    assert.deepEqual(sequenciaImpressa(documento), FIX.sequencia, "campo a campo e na ordem (Q3 = A)");
  });
});

test("T-imp-03 sem permissão de checklist, só a seção do checklist sai do papel", async () => {
  await comDocumento({ canReadChecklist: false }, (documento) => {
    const inicio = FIX.sequencia.indexOf("Checklist do guincho");
    const fim = FIX.sequencia.indexOf("Histórico de custódias");
    assert.ok(inicio > 0 && fim > inicio, "as duas seções estão no oráculo");
    assert.deepEqual(sequenciaImpressa(documento), [...FIX.sequencia.slice(0, inicio), ...FIX.sequencia.slice(fim)]);
  });
});

test("T-imp-03 allowlist: nenhum id, organização técnica ou ação de tela chega ao papel", async () => {
  await comDocumento({}, (documento) => {
    const impresso = sequenciaImpressa(documento).join("\n").toLowerCase();
    for (const proibido of FIX.allowlist.nuncaNoImpresso) {
      assert.ok(!impresso.includes(proibido.toLowerCase()), `o dossiê não expõe "${proibido}"`);
    }
    assert.equal(elements(documento, (el) => el.localName === "button" && !el.hasAttribute("aria-label")).length, 0, "sem botão de ação");
  });
});

// A folha A4 é mais estreita que o limite de celular (768px), que esconde `.ui-table-wrap`. Sem a volta explícita no
// papel, checklist, histórico e débitos imprimem só o título da seção.
test("T-imp-03 papel: as tabelas do dossiê aparecem na folha A4", async () => {
  await comDocumento({}, (documento) => {
    const tabelas = elements(documento, (el) => hasClass(el, "ui-table-wrap"));
    assert.equal(tabelas.length, FIX.tabelas.length, FIX.tabelas.join(", "));
  });
  const css = readFileSync(new URL(FIX.css.arquivo, import.meta.url), "utf8");
  const impressao = css.slice(css.indexOf("@media print {\n  body.dossie-printing"));
  for (const { seletor, declaracoes } of FIX.css.regras) {
    const inicio = impressao.indexOf(`${seletor} {`);
    assert.ok(inicio > 0, `regra de impressão: ${seletor}`);
    const corpo = impressao.slice(impressao.indexOf("{", inicio) + 1, impressao.indexOf("}", inicio));
    for (const declaracao of declaracoes) assert.ok(corpo.includes(declaracao), `${seletor}: ${declaracao}`);
  }
});

test("T-imp-03 papel: todos os encargos saem, sem a paginação da tela", async () => {
  const statement = FIX.caso.statement;
  assert.ok(statement);
  const total = FIX.encargosPorPaginaNaTela * 2 + 5;
  const lines = Array.from({ length: total }, (_, i) => ({ ...statement.lines[0], id: `linha-${i + 1}`, periodSeq: i + 1 }));
  await comDocumento({ statement: { ...statement, lines } }, (documento) => {
    const seq = sequenciaImpressa(documento);
    assert.deepEqual(seq.filter((texto) => texto.startsWith("Diária #")), lines.map((line) => `Diária #${line.periodSeq}`));
    for (const controle of ["Anterior", "Próxima"]) assert.ok(!seq.includes(controle), controle);
  });
});
