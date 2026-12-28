import type { CSSProperties } from "react";

import type { EstoqueViewModel } from "./estoque.shared";
import {
  EstoqueAbas,
  EstoqueCabecalho,
  EstoqueConteudo,
  EstoqueEstados,
  EstoqueFiltro,
  EstoqueKpis,
  RankingConsumo,
} from "./estoque.shared";

// B-LEG-M13-08 (fatia 08b) — Aparência B "Analítica": conteúdo em duas colunas com o "Ranking de consumo" fixo ao lado
// (barras de QUANTIDADE; dinheiro segue sendo só `formatValor` dos números do servidor). Miolo da referência
// `screen-refs/estoque-3opcoes.reference.html` (opção B); composição pura, sem fetch nem estado de negócio.
// O ranking vem ANTES da lista na leitura (cartões, gráfico, lista) e à direita na tela; sem largura para as duas
// colunas, ele fica acima da lista.
const analyticRowStyle: CSSProperties = { display: "flex", flexDirection: "row-reverse", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };

export function EstoqueViewB(model: EstoqueViewModel) {
  return (
    <section className="page-stack work-orders-page" data-aparencia="B">
      <EstoqueCabecalho model={model} />
      <EstoqueAbas model={model} />
      <EstoqueEstados model={model} />
      <EstoqueKpis model={model} />
      <div style={analyticRowStyle}>
        <aside aria-label="Ranking de consumo" style={{ flex: "1 1 340px", minWidth: 0 }}>
          <RankingConsumo model={model} />
        </aside>
        <div className="page-stack" style={{ flex: "2.4 1 600px", minWidth: 0 }}>
          <EstoqueFiltro model={model} />
          <EstoqueConteudo model={model} />
        </div>
      </div>
    </section>
  );
}
