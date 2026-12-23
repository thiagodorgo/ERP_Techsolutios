import type { CSSProperties } from "react";

import type { EstoqueViewModel } from "./estoque.shared";
import {
  EstoqueAbas,
  EstoqueCabecalho,
  EstoqueConteudo,
  EstoqueEstados,
  EstoqueKpis,
  RankingConsumo,
} from "./estoque.shared";

// B-LEG-M13-08 (fatia 08b) — Aparência B "Analítica": conteúdo em duas colunas com o "Ranking de consumo"
// fixo ao lado (variante com minibarras — razão de QUANTIDADE contra o topo do ranking, matemática de exibição;
// dinheiro segue sendo só `formatValor` dos números do servidor). Miolo da referência
// `screen-refs/estoque-3opcoes.reference.html` (opção B); composição pura, sem fetch nem estado de negócio.
const analyticGridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) 360px",
  gap: 16,
  alignItems: "start",
};

export function EstoqueViewB(model: EstoqueViewModel) {
  return (
    <div data-aparencia="B" style={{ color: "var(--text-strong)" }}>
      <EstoqueCabecalho model={model} />
      <EstoqueAbas model={model} />
      <EstoqueEstados model={model} />
      <EstoqueKpis model={model} />
      <div style={analyticGridStyle}>
        <div style={{ minWidth: 0 }}>
          <EstoqueConteudo model={model} />
        </div>
        <aside aria-label="Ranking de consumo" style={{ minWidth: 0 }}>
          <RankingConsumo model={model} variante="barras" />
        </aside>
      </div>
    </div>
  );
}
