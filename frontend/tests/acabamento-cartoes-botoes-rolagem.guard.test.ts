import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Acabamento do web: o que segura o alinhamento dos cartões de indicador, a cor única do botão principal e a
// página que não rola de lado. A posição em si se mede no navegador; aqui ficam as regras que a produzem.

const ler = (caminho: string) => readFileSync(new URL(`../src/${caminho}`, import.meta.url), "utf8").replace(/\r/g, "");
const css = ler("styles/app.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** Junta as declarações de toda regra cujo seletor (um dos itens da lista) é exatamente o pedido. */
const regra = (seletor: string): string =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(",").some((s) => s.trim() === seletor)).map((m) => m[2]).join(";").replace(/\s+/g, " ");

test("cartão de indicador: o conteúdo começa no topo, mesmo quando o cartão é um botão esticado", () => {
  assert.match(regra(".pat-kpi"), /display: flex/);
  assert.match(regra(".pat-kpi"), /flex-direction: column/);
  assert.match(regra(".pat-kpi"), /justify-content: flex-start/);
  assert.match(regra(".leiloes-incluir__cartoes .pat-kpi"), /flex-direction: row/);
});

test("notas fiscais: o selo que desce para baixo do ícone não desalinha o número", () => {
  assert.match(regra(".fiscal-kpis:has(.pat-kpi__tag) .pat-kpi__head"), /min-height: 68px/);
});

test("botão principal tem uma cor só: a de ação, a mesma do .pat-btn--primary", () => {
  for (const seletor of [".ui-button--primary", ".pat-btn--primary"]) assert.match(regra(seletor), /background: var\(--tela-acao\)/, seletor);
  assert.doesNotMatch(css, /\.(acao-pagina|frota-janela) \.ui-button--primary/);
});

test("a página não rola de lado: a coluna encolhe e a tabela larga rola dentro do cartão", () => {
  assert.match(regra(".page-stack"), /grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(regra(".saidas-table-scroll"), /overflow-x: auto/);
  assert.match(regra(".saidas-table-scroll"), /contain: inline-size/);
  assert.match(ler("modules/patios/processes/components/aparencias/exitQueue.shared.tsx"), /className="saidas-table-scroll"/);
  for (const tela of ["ProcessosViewB", "ExitQueueViewB"]) {
    assert.doesNotMatch(ler(`modules/patios/processes/components/aparencias/${tela}.tsx`), /gridTemplateColumns: "1\.1fr 1fr 1fr"/, tela);
  }
});

test("atalho de período usa o tamanho de botão dos demais botões da linha de filtros", () => {
  const tela = ler("modules/patios/processes/pages/ExitQueueScreen.tsx");
  const botao = tela.slice(tela.lastIndexOf("<Button", tela.indexOf("Últimos 7 dias")), tela.indexOf("Últimos 7 dias"));
  assert.match(botao, /size="sm"/);
});
