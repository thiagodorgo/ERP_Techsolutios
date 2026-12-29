import { SingleDesignNotice } from "../../../appearance";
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

// B-LEG-M13-08 (fatia 08b) — desenho único do Estoque (B-CONFIGURACOES-USUARIO; era a aparência A "Padrão fiel com BI"): o miolo fiel da tela atual (cabeçalho + busca,
// abas, KPIs clicáveis, tabela densa), com o novo bloco "Ranking de consumo" acima do conteúdo. Composição pura
// — o modelo vem pronto do contêiner; nada de fetch, estado de negócio ou cálculo monetário aqui.
export function EstoqueViewA(model: EstoqueViewModel) {
  return (
    <section className="page-stack work-orders-page" data-aparencia="A">
      <EstoqueCabecalho model={model} />
      <SingleDesignNotice screenKey="estoque" />
      <EstoqueAbas model={model} />
      <EstoqueEstados model={model} />
      <EstoqueKpis model={model} />
      <div style={estoqueSectionStyle}>
        <RankingConsumo model={model} />
      </div>
      <EstoqueFiltro model={model} />
      <EstoqueConteudo model={model} />
    </section>
  );
}
