import type { EstoqueViewModel } from "./estoque.shared";
import {
  EstoqueAbas,
  EstoqueCabecalho,
  EstoqueConteudo,
  EstoqueEstados,
  EstoqueFiltro,
  EstoqueKpis,
  RankingConsumo,
  estoqueSectionStyle,
} from "./estoque.shared";

// B-LEG-M13-08 (fatia 08b) — Aparência C "Mapa de custódia": leitura em cartões — KPIs clicáveis, "Ranking de
// consumo" e itens como grade de cartões de custódia (`itensVariante="cartoes"`), com saldo, ponto de pedido e
// situação de reposição à vista. A matriz item×custodiante da referência NÃO é reproduzida: o modelo desta
// fatia não carrega dados de custódia por item (degradação honesta, registrada no diário do braço). Composição
// pura — sem fetch, sem estado de negócio, sem cálculo monetário (dinheiro = `formatValor` do servidor).
export function EstoqueViewC(model: EstoqueViewModel) {
  return (
    <section className="page-stack work-orders-page" data-aparencia="C">
      <EstoqueCabecalho model={model} />
      <EstoqueAbas model={model} />
      <EstoqueEstados model={model} />
      <EstoqueKpis model={model} />
      <div style={estoqueSectionStyle}>
        <RankingConsumo model={model} />
      </div>
      <EstoqueFiltro model={model} />
      <EstoqueConteudo model={model} itensVariante="cartoes" />
    </section>
  );
}
