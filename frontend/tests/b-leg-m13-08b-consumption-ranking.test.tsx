import assert from "node:assert/strict";
import test from "node:test";
import React, { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { APPEARANCE_SCREENS } from "../src/modules/appearance/appearance.registry";
import {
  chipFiltroRanking,
  type EstoqueItemRow,
  type EstoqueMovementRow,
  type EstoqueRankingRow,
  type EstoqueViewModel,
} from "../src/modules/inventory/pages/views/estoque.shared";
import { EstoqueViewA } from "../src/modules/inventory/pages/views/EstoqueViewA";
import { EstoqueViewB } from "../src/modules/inventory/pages/views/EstoqueViewB";
import { EstoqueViewC } from "../src/modules/inventory/pages/views/EstoqueViewC";

// ---------------------------------------------------------------------------------------------------------------
// B-LEG-M13-08 fatia 08b (plano-B-LEG-M13-08.md §5, §9) — T-08B-03: o Estoque entrega as 3 aparências registradas
// com o ranking de consumo CLICÁVEL (botão de verdade: teclado/foco equivalentes de graça) que filtra a lista, e
// TODAS as operações atuais preservadas em A, B e C (sem permissão = ESCONDIDO, não desabilitado; estados loading,
// vazio, erro e dados desatualizados honestos; dinheiro só formatValor dos números do servidor — sem soma nova).
//
// Rótulos do registro = seletor da referência aprovada `screen-refs/estoque-3opcoes.reference.html`
// (">A · Padrão fiel com BI<", ">B · Analítica<", ">C · Mapa de custódia<"); o guard aparencia-registro.guard.test.ts
// já mapeia estoque → essa referência (SCREEN_REFERENCES:40).
//
// Vermelho-controle na base (69ab4d961): EstoqueViewA/B/C e estoque.shared NÃO EXISTEM — o import falha
// (ERR_MODULE_NOT_FOUND) e a entrada "estoque" não está no registro.
// ---------------------------------------------------------------------------------------------------------------

const VIEWS = [
  ["A", EstoqueViewA],
  ["B", EstoqueViewB],
  ["C", EstoqueViewC],
] as const;

const ITEM: EstoqueItemRow = {
  id: "itm-1",
  sku: "MAT-001",
  name: "Parafuso",
  unit: "un",
  saldo: 12,
  minQuantity: 4,
  maxQuantity: null,
  reorderPoint: null,
  needsReorder: false,
  belowMin: false,
  avgCost: 8.5,
  abcClass: "A",
  isActive: true,
};

const MOV: EstoqueMovementRow = {
  id: "mov-1",
  createdAt: "2026-12-01T10:00:00.000Z",
  type: "saida",
  itemLabel: "MAT-001 · Parafuso",
  quantidadeSinalizada: -4,
  unitCost: 100,
  workOrderLabel: null,
  reason: null,
};

const RANKING: readonly EstoqueRankingRow[] = [
  { id: "itm-1", sku: "MAT-001", name: "Parafuso", abcClass: "A", consumedQuantity: 10, consumedValue: 1000, position: 1 },
  { id: "itm-2", sku: "MAT-002", name: "Porca", abcClass: "B", consumedQuantity: 5, consumedValue: 250.5, position: 2 },
];

const noop = (): undefined => undefined;

function model(over: Partial<EstoqueViewModel> = {}): EstoqueViewModel {
  return {
    aba: "itens",
    q: "",
    podeCriar: true,
    podeMover: true,
    podeEditar: true,
    podeContar: true,
    carregando: false,
    erro: null,
    desatualizado: false,
    ultimaAtualizacao: null,
    kpis: { ativos: 1, abaixoMin: 0, repor: 0, movimentosPeriodo: 1 },
    itens: [ITEM],
    movimentos: [MOV],
    ranking: RANKING,
    rankingCarregando: false,
    contagensNode: <div>MARCA-CONTAGENS</div>,
    abaixoMinOnly: false,
    needsReorderOnly: false,
    busyId: null,
    // As ações e o link do item moram no detalhe que a linha abre.
    itemAberto: "itm-1",
    onAba: noop,
    onSearch: noop,
    onTentarNovamente: noop,
    onNovoItem: noop,
    onRegistrarMovimento: noop,
    onEditarItem: noop,
    onToggleAtivo: noop,
    onRecalcularAbc: noop,
    onToggleBelowMin: noop,
    onToggleNeedsReorder: noop,
    onFiltrarRanking: noop,
    ...over,
  };
}

function render(node: ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
}

/** Tags <button …> do ranking: o bloco clicável é um botão de verdade (teclado/foco equivalentes). */
function botoesRanking(html: string): string[] {
  return [...html.matchAll(/<button[^>]*aria-label="[^"]*filtrar[^"]*"[^>]*>/gi)].map((m) => m[0]);
}

test("T-08B-03: Estoque entrega A B C com ranking clicável e operações preservadas", () => {
  // (0) Registro: a tela entra no menu de aparência com os rótulos da referência aprovada.
  const estoque = APPEARANCE_SCREENS.find((screen) => screen.key === "estoque");
  assert.ok(estoque, `telas no registro: ${JSON.stringify(APPEARANCE_SCREENS.map((s) => s.key))}`);
  assert.equal(estoque.label, "Estoque");
  assert.deepEqual(
    estoque.options.map((option) => [option.value, option.label]),
    [
      ["A", "Padrão fiel com BI"],
      ["B", "Analítica"],
      ["C", "Mapa de custódia"],
    ],
    "rótulos = seletor de estoque-3opcoes.reference.html",
  );

  // (0b) Helper puro do chip: o filtro ativo só vira chip quando casa com uma linha do ranking.
  assert.equal(chipFiltroRanking(RANKING, "MAT-001"), "MAT-001 · Parafuso");
  assert.equal(chipFiltroRanking(RANKING, "mat-002"), "MAT-002 · Porca", "maiúsculas/minúsculas não importam");
  assert.equal(chipFiltroRanking(RANKING, "OUTRO"), null);
  assert.equal(chipFiltroRanking(RANKING, ""), null);
  assert.equal(chipFiltroRanking(null, "MAT-001"), null);

  for (const [letter, View] of VIEWS) {
    const rotulo = `view ${letter}`;
    const html = render(<View {...model()} />);

    // (1) Raiz marcada com a aparência (o guard de registro alcança A/B/C a partir do contêiner).
    assert.equal(html.includes(`data-aparencia="${letter}"`), true, `${rotulo}: raiz data-aparencia="${letter}"`);

    // (2) Ranking de consumo visível, com os números do servidor formatados (sem cálculo monetário no frontend).
    assert.equal(html.includes("Ranking de consumo"), true, `${rotulo}: título do ranking`);
    assert.equal(html.includes("MAT-002"), true, `${rotulo}: linha MAT-002 do ranking`);
    assert.match(html, /R\$\s*1\.000,00/, `${rotulo}: valor consumido formatado`);
    assert.match(html, /R\$\s*250,50/, `${rotulo}: segundo valor consumido`);

    // (3) Bloco clicável de verdade: <button> por linha, aria-label com o SKU e "filtrar", aria-pressed=false sem filtro.
    const botoes = botoesRanking(html);
    assert.equal(botoes.length, 2, `${rotulo}: um botão por linha do ranking — ${JSON.stringify(botoes)}`);
    assert.equal(botoes.every((tag) => tag.includes('aria-pressed="false"')), true, `${rotulo}: nada pressionado sem filtro`);
    assert.equal(botoes.some((tag) => tag.includes("MAT-001")), true, `${rotulo}: aria-label traz o SKU`);

    // (4) KPIs de contagem preservados (títulos da tela atual).
    for (const titulo of ["Itens ativos", "Abaixo do mínimo", "Precisam repor", "Movimentações no período"]) {
      assert.equal(html.includes(titulo), true, `${rotulo}: KPI "${titulo}"`);
    }

    // (5) Operações preservadas: criar, mover, recalcular ABC, editar e o link do detalhe.
    assert.equal(html.includes("Novo item"), true, `${rotulo}: Novo item`);
    assert.match(html, /Movimento<\/button>/, `${rotulo}: botão Movimento`);
    assert.equal(html.includes("Recalcular ABC"), true, `${rotulo}: Recalcular ABC`);
    assert.equal(html.includes("Editar item MAT-001"), true, `${rotulo}: editar o item`);
    assert.equal(html.includes('href="/inventory/itm-1"'), true, `${rotulo}: link do detalhe do item`);

    // (6) Sem termo técnico na UI.
    assert.doesNotMatch(html, /tenant|abc_class|consumption|inventory_items/i, `${rotulo}: linguagem do operador`);
  }

  // (7) Filtro ativo: a linha clicada fica pressionada e o chip diz o que está filtrando (A, B e C).
  for (const [letter, View] of VIEWS) {
    const html = render(<View {...model({ q: "MAT-001" })} />);
    const botoes = botoesRanking(html);
    const pressionado = botoes.filter((tag) => tag.includes('aria-pressed="true"'));
    assert.equal(pressionado.length, 1, `view ${letter}: só a linha clicada fica pressionada — ${JSON.stringify(botoes)}`);
    assert.equal(pressionado[0]!.includes("MAT-001"), true, `view ${letter}: a pressionada é MAT-001`);
    assert.match(html, /Filtro:\s*MAT-001\s*·\s*Parafuso/, `view ${letter}: chip do filtro ativo`);
  }

  // (8) Ranking indisponível (rota fora do ar/sem dado): degrada honestamente, sem chip nem botões de filtro.
  for (const [letter, View] of VIEWS) {
    const html = render(<View {...model({ ranking: null })} />);
    assert.equal(html.includes("Ranking de consumo indisponível"), true, `view ${letter}: vazio honesto do ranking`);
    assert.equal(botoesRanking(html).length, 0, `view ${letter}: nenhum botão de filtro sem ranking`);
    assert.equal(html.includes("Filtro:"), false, `view ${letter}: nenhum chip sem ranking`);
    assert.equal(html.includes("Novo item"), true, `view ${letter}: o resto da tela segue inteiro`);
  }

  // (8b) Ranking recusado a quem é de um pátio: diz que o acesso não é permitido; recalcular a curva ABC some.
  for (const [letter, View] of VIEWS) {
    const html = render(<View {...model({ ranking: null, rankingNegado: true, podeRecalcularAbc: false, itens: [{ ...ITEM, avgCost: null }] })} />);
    assert.equal(html.includes("Acesso não permitido"), true, `view ${letter}: recusa dita`);
    assert.equal(html.includes("Ranking de consumo indisponível"), false, `view ${letter}: recusa não é falha`);
    assert.equal(html.includes("Recalcular ABC"), false, `view ${letter}: sem recalcular`);
    assert.equal(html.includes("Editar"), true, `view ${letter}: editar segue`);
    assert.equal(html.includes("R$ 0,00") || html.includes("R$\u00a00,00"), false, `view ${letter}: custo escondido não vira zero`);
  }

  // (9) Ranking carregando: diz que está carregando, não inventa linha.
  for (const [, View] of VIEWS) {
    const html = render(<View {...model({ rankingCarregando: true, ranking: [] })} />);
    assert.equal(html.includes("Carregando ranking"), true, "loading honesto do ranking");
    assert.equal(botoesRanking(html).length, 0, "nenhum botão de filtro enquanto carrega");
  }

  // (10) Sem permissão = ESCONDIDO (mesma predicada do servidor), não desabilitado.
  for (const [letter, View] of VIEWS) {
    const html = render(<View {...model({ podeCriar: false, podeMover: false, podeEditar: false })} />);
    assert.equal(html.includes("Novo item"), false, `view ${letter}: Novo item escondido`);
    assert.doesNotMatch(html, /Movimento<\/button>/, `view ${letter}: Movimento escondido`);
    assert.equal(html.includes("Recalcular ABC"), false, `view ${letter}: Recalcular ABC escondido`);
    assert.equal(html.includes("Editar item MAT-001"), false, `view ${letter}: editar escondido`);
    assert.equal(html.includes('aria-disabled="true"'), false, `view ${letter}: nada de botão desabilitado no lugar`);
    assert.equal(html.includes("Ranking de consumo"), true, `view ${letter}: leitura segue disponível`);
  }

  // (11) Contagens: o nó do contêiner aparece na aba; sem permissão, o vazio honesto atual.
  for (const [, View] of VIEWS) {
    assert.equal(render(<View {...model({ aba: "contagens" })} />).includes("MARCA-CONTAGENS"), true, "contagens renderizadas pelo contêiner");
    const negado = render(<View {...model({ aba: "contagens", podeContar: false, contagensNode: null })} />);
    assert.equal(negado.includes("Sem acesso à contagem cíclica"), true, "contagens sem permissão: vazio honesto");
  }

  // (12) Estados: erro, dados desatualizados (faixa compartilhada), vazio e carregando.
  for (const [letter, View] of VIEWS) {
    const erro = render(<View {...model({ erro: "Falha ao carregar o estoque" })} />);
    assert.equal(erro.includes("Falha ao carregar o estoque"), true, `view ${letter}: mensagem de erro`);
    assert.match(erro, /Tentar novamente/, `view ${letter}: retry do erro`);

    const stale = render(<View {...model({ desatualizado: true, ultimaAtualizacao: "2026-12-01T10:00:00.000Z" })} />);
    assert.match(stale, /Dados desatualizados/, `view ${letter}: faixa de dados desatualizados`);

    const vazio = render(<View {...model({ itens: [] })} />);
    assert.equal(vazio.includes("Nenhum item encontrado"), true, `view ${letter}: vazio honesto dos itens`);

    const carregando = render(<View {...model({ itens: [], carregando: true })} />);
    assert.equal(carregando.includes("Nenhum item encontrado"), false, `view ${letter}: carregando não é vazio`);
  }

  // (13) Aba de movimentações: tipo com rótulo PT-BR, item, quantidade sinalizada e custo do servidor.
  for (const [letter, View] of VIEWS) {
    const movimentos = render(<View {...model({ aba: "movimentacoes" })} />);
    assert.equal(movimentos.includes("Saída"), true, `view ${letter}: rótulo do tipo saida`);
    assert.equal(movimentos.includes("MAT-001 · Parafuso"), true, `view ${letter}: item da movimentação`);
    assert.match(movimentos, /[−-]\s*4/, `view ${letter}: quantidade sinalizada`);
    assert.match(movimentos, /R\$\s*100,00/, `view ${letter}: custo unitário formatado`);

    const vazio = render(<View {...model({ aba: "movimentacoes", movimentos: [] })} />);
    assert.equal(vazio.includes("Nenhuma movimentação encontrada"), true, `view ${letter}: vazio honesto das movimentações`);
  }
});
