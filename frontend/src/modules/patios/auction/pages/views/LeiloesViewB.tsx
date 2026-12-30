import { CategoryDonut, ColumnBars } from "../../../../../components/charts";
import { PageHeader } from "../../../../../components/patterns";
import { SingleDesignNotice } from "../../../../appearance";
import { RetiradosBlocks } from "../../components/RetiradosPanel";
import type { AuctionClassification } from "../../auction.types";
import { MiniCalendar, NextEventCard } from "./leiloes.agenda";
import {
  AptosBlock,
  FunnelStageBar,
  LEILOES_KICKER,
  LEILOES_SUBTITLE,
  LEILOES_TITLE,
  LeiloesKpiGrid,
  LeiloesListCard,
  LeiloesStateBanner,
  classesSegments,
  monthRange,
  monthShort,
  monthsColumnItems,
} from "./leiloes.shared";
import type { LeiloesViewModel } from "./leiloes.view-model";

// B-LEG-M06-01 (01c) / B-CONFIGURACOES-USUARIO (F7) — Leilões, desenho único: indicadores, painel de BI e a lista.
// Da antiga C vieram o próximo leilão, a agenda do mês (com os dias de edital, que filtra) e os aptos sem leilão, numa
// linha de três cartões após a lista. A aba "Retirados" mostra os blocos próprios dela. PURA.
export function LeiloesViewB({ model }: { readonly model: LeiloesViewModel }) {
  const months = monthsColumnItems(model);
  const classes = classesSegments(model);
  const retirados = model.tab === "retirados";
  const ready = model.status === "ready" && !retirados;
  return (
    <div className="pat-page leiloes-page" data-aparencia="B">
      <PageHeader kicker={LEILOES_KICKER} title={LEILOES_TITLE} subtitle={LEILOES_SUBTITLE} actions={model.headerActions} />
      <SingleDesignNotice screenKey="leiloes" />
      <LeiloesStateBanner model={model} />
      {model.filterCard}
      {retirados ? <RetiradosBlocks model={model} /> : <LeiloesKpiGrid model={model} withTrend />}
      {ready ? (
        <div className="leiloes-bi leiloes-bi--graficos">
          <section className="leiloes-bi__card" aria-label="Leilões e veículos por mês">
            <h2 className="leiloes-bi__tit">Por mês</h2>
            {months.length > 0 ? (
              <ColumnBars
                items={months}
                ariaLabel="Veículos a leiloar por mês"
                pressedKey={model.filter?.key ?? null}
                onSelect={(key) => {
                  const month = key.replace("mes-", "");
                  const range = monthRange(month);
                  if (range) model.onFilter({ key, label: `Leilões de ${monthShort(month)}`, filters: { auctionOnFrom: range.from, auctionOnTo: range.to } });
                }}
              />
            ) : (
              <p className="leiloes-bi__vazio">Sem leilões com data para agrupar por mês.</p>
            )}
          </section>
          <section className="leiloes-bi__card" aria-label="Leilões por classificação">
            <h2 className="leiloes-bi__tit">Por classificação</h2>
            {classes.length > 0 ? (
              <CategoryDonut
                segments={classes}
                centerValue={classes.reduce((sum, segment) => sum + (segment.count ?? 0), 0)}
                centerLabel="leilões"
                ariaLabel="Leilões por classificação"
                pressedKey={model.filter?.key ?? null}
                onSelect={(key) => model.onFilter({ key, label: key === "none" ? "Sem classificação" : classes.find((segment) => segment.key === key)?.label ?? "Classificação", filters: { classification: key === "none" ? "none" : (key as AuctionClassification) } })}
              />
            ) : (
              <p className="leiloes-bi__vazio">Sem leilões para agrupar por classificação.</p>
            )}
          </section>
          <section className="leiloes-bi__card leiloes-bi__card--funil" aria-label="Veículos por etapa do funil">
            <h2 className="leiloes-bi__tit">Funil dos veículos</h2>
            <FunnelStageBar model={model} />
            <p className="leiloes-bi__nota">Clique numa etapa para ver os veículos na aba do funil.</p>
          </section>
        </div>
      ) : null}
      <LeiloesListCard model={model} />
      {ready ? (
        <div className="leiloes-bi leiloes-bi--agenda" aria-label="Agenda e próximos passos">
          <NextEventCard model={model} />
          <AptosBlock model={model} />
          <MiniCalendar model={model} />
        </div>
      ) : null}
    </div>
  );
}
