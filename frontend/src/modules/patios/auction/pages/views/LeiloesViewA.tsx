import { PageHeader } from "../../../../../components/patterns";
import { RetiradosBlocks } from "../../components/RetiradosPanel";
import { LEILOES_KICKER, LEILOES_SUBTITLE, LEILOES_TITLE, LeiloesKpiGrid, LeiloesListCard, LeiloesStateBanner } from "./leiloes.shared";
import type { LeiloesViewModel } from "./leiloes.view-model";

// B-LEG-M06-01 (01c) — Aparência A: "Lista padrão com indicadores". A vista mais direta (molde da tela-modelo
// `WorkOrdersPage`): cabeçalho padrão, os 5 indicadores clicáveis e a lista com abas e a linha que abre o detalhe.
// É PURA: recebe o modelo pronto do contêiner e não busca nada.
export function LeiloesViewA({ model }: { readonly model: LeiloesViewModel }) {
  return (
    <div className="pat-page leiloes-page" data-aparencia="A">
      <PageHeader kicker={LEILOES_KICKER} title={LEILOES_TITLE} subtitle={LEILOES_SUBTITLE} actions={model.headerActions} />
      <LeiloesStateBanner model={model} />
      {model.filterCard}
      {model.tab === "retirados" ? <RetiradosBlocks model={model} /> : <LeiloesKpiGrid model={model} />}
      <LeiloesListCard model={model} />
    </div>
  );
}
