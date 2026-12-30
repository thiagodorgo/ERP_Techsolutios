import { useMemo } from "react";

import { ColumnBars, ProportionBars } from "../../../../../components/charts";
import type { ColumnBarTone } from "../../../../../components/charts";
import { SingleDesignNotice } from "../../../../appearance";
import { formatCount } from "../../processes.adapter";
import { destinationFilters, monthFilters, monthLongLabel, monthShortLabel, NO_SERVER_DATA, yardDaysFilters } from "../../exit-queue.list";
import type { ExitAggregates, ProcessesFilters } from "../../processes.types";
import { useExitAggregates, useProcessCounts } from "../../useProcesses";
import type { ExitAggregatesLoad } from "../../useProcesses";
import {
  EXIT_INDICATORS,
  ExitForbidden,
  ExitIndicatorRow,
  exitIndicatorSpecs,
  ExitListCard,
  ExitQueueHeader,
  ExitQueueNotice,
  type ExitQueueViewProps,
  ExitRetry,
  EXIT_QUEUE_COPY,
} from "./exitQueue.shared";
import { ListBanners } from "./processos.shared";

// B-LEG-M01-01 (fatia 01c) / B-CONFIGURACOES-USUARIO (F7) — Outros destinos / Ordens judiciais, desenho único: lista
// com painel analítico. Os cartões vêm prontos do servidor (GET /impound-processes/exit-aggregates, no mesmo recorte de
// pátio e organização). Cada barra que tem filtro na lista é um botão; a contagem por vara fica só para leitura.
// Da antiga C veio "De onde saíram" (por pátio de origem).

const YARD_DAY_TONES: readonly ColumnBarTone[] = ["age-recent", "age-week", "age-old", "age-critical", "age-critical"];
const DESTINATION_COLORS: Readonly<Record<string, string>> = {
  AUTHORITY: "var(--color-status-info)",
  SAME_TENANT_YARD: "var(--color-status-audit)",
  REPAIR: "var(--color-status-warning)",
  THEFT_REPORT: "var(--color-status-danger)",
  OTHER: "var(--text-secondary)",
  JUDICIAL: "var(--color-status-pending)",
};

export const analyticCardStyle = { background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 12, padding: "14px 16px", minWidth: 0 } as const;
export const analyticTitleStyle = { margin: "0 0 10px", fontSize: 13, fontWeight: 800, color: "var(--text-strong)" } as const;
export const analyticSmallStyle = { marginLeft: 6, fontSize: 11, fontWeight: 600, color: "var(--text-secondary)" } as const;
export const analyticNoteStyle = { margin: 0, fontSize: 12, color: "var(--text-secondary)" } as const;

/** O que um cartão analítico mostra quando os agregados não chegaram (carregando, sem permissão, erro ou sem servidor). */
export function AggregatesFallback({ load }: { readonly load: ExitAggregatesLoad }) {
  if (load.status === "loading") return <p className="pat-processes-style-bda8d554" aria-busy="true">Carregando…</p>;
  if (load.status === "forbidden") return <p className="pat-processes-style-bda8d554">Acesso não permitido.</p>;
  if (load.status === "error") return <p className="pat-processes-style-bda8d554">Não foi possível carregar os números do servidor.</p>;
  return <p className="pat-processes-style-bda8d554">{NO_SERVER_DATA}</p>;
}

/** Foco que vale no MESMO período dos agregados: o número da barra é o total da lista depois do clique. */
export function withAggregatePeriod(aggregates: ExitAggregates, filters: Partial<ProcessesFilters>): Partial<ProcessesFilters> {
  return { periodField: "exit", periodStart: aggregates.periodStart.slice(0, 10), periodEnd: aggregates.periodEnd.slice(0, 10), ...filters };
}

export function ExitQueueViewB(props: ExitQueueViewProps) {
  const { queue, headerActions, focus, onFocus, onClearFocus, today, denied, error, otherQueueLink, yardId } = props;
  const indicators = EXIT_INDICATORS[queue];
  const specs = useMemo(() => exitIndicatorSpecs(queue, indicators.map((item) => item.key), today), [queue, indicators, today]);
  const { counts } = useProcessCounts(specs, !denied, 0, yardId);
  const { load } = useExitAggregates(queue, yardId, !denied);
  const aggregates = load.status === "ready" ? load.aggregates : null;
  const isOther = queue === "other_destinations";

  const trend = aggregates?.trend;
  const trendText = trend
    ? `${trend.delta > 0 ? "+" : ""}${trend.delta} em relação ao período anterior (${trend.current} agora, ${trend.previous} antes)`
    : null;

  return (
    <div data-aparencia="B">
      <ExitQueueHeader queue={queue} actions={denied ? null : headerActions} />
      {!denied ? props.advancedFilters : null}
      <SingleDesignNotice screenKey={isOther ? "outros-destinos" : "ordens-judiciais"} />
      {denied ? (
        <ExitForbidden queue={queue} />
      ) : (
        <>
          <ListBanners error={null} stale={props.stale} lastUpdatedAt={props.lastUpdatedAt} denied={false} onRetry={props.onRetry} noun={EXIT_QUEUE_COPY[queue].noun} />
          <ExitIndicatorRow queue={queue} indicators={indicators} counts={counts} focus={focus} onFocus={onFocus} onClearFocus={onClearFocus} today={today} disabled={Boolean(error)} />
          <p className="pat-processes-style-9ed9878f">
            Tendência: <strong>{trendText ?? NO_SERVER_DATA}</strong>
          </p>
          <ExitRetry queue={queue} error={error} onRetry={props.onRetry} />

          <div className={isOther ? "pat-exit-queue-charts" : "graficos-tres"}>
            <section className="pat-processes-style-ed6f4287" aria-label={isOther ? "Saídas por mês" : "Ordens por mês"} data-grafico="saidas-por-mes">
              <h3 className="pat-processes-style-80adcb91">
                {isOther ? "Saídas por mês" : "Ordens por mês"}
                <small className="pat-processes-style-d637c8f2">últimos 6 meses</small>
              </h3>
              {aggregates ? (
                <ColumnBars
                  ariaLabel={isOther ? "Saídas por mês — filtrar a lista pelo mês" : "Ordens judiciais por mês — filtrar a lista pelo mês"}
                  pressedKey={focus?.key.startsWith("month:") ? focus.key.slice(6) : null}
                  onSelect={(month) => {
                    const filters = monthFilters(month);
                    if (filters) onFocus({ key: `month:${month}`, label: `Saídas em ${monthLongLabel(month)}`, filters });
                  }}
                  items={aggregates.monthlySeries.map((point) => {
                    // O total do mês na fila: o servidor já separa outro destino e judicial; a fila O só conta o judicial.
                    const bars = isOther
                      ? [
                          { tone: "inflow" as const, value: point.otherDestinations },
                          { tone: "outflow" as const, value: point.judicial },
                        ]
                      : [{ tone: "outflow" as const, value: point.judicial }];
                    return {
                      key: point.month,
                      label: monthShortLabel(point.month),
                      ariaLabel: isOther
                        ? `${monthLongLabel(point.month)}: ${point.otherDestinations} para outro destino e ${point.judicial} por ordem judicial — filtrar a lista`
                        : `${monthLongLabel(point.month)}: ${point.judicial} por ordem judicial — filtrar a lista`,
                      bars,
                    };
                  })}
                />
              ) : (
                <AggregatesFallback load={load} />
              )}
              {aggregates && isOther ? (
                <p className="pat-processes-style-aa7cdf35">Verde: outro destino · vermelho: ordem judicial.</p>
              ) : null}
            </section>

            {isOther ? (
              <section className="pat-processes-style-ed6f4287" aria-label="Para onde foram" data-grafico="para-onde-foram">
                <h3 className="pat-processes-style-80adcb91">
                  Para onde foram<small className="pat-processes-style-d637c8f2">no período dos últimos 6 meses</small>
                </h3>
                {aggregates ? (
                  <ProportionBars
                    ariaLabel="Saídas por destino — filtrar a lista pelo destino"
                    pressedKey={focus?.key.startsWith("dest:") ? focus.key.slice(5) : null}
                    onSelect={(key) => {
                      const bucket = aggregates.byDestination.find((item) => item.key === key);
                      const filters = destinationFilters(key);
                      if (bucket && filters) onFocus({ key: `dest:${key}`, label: `Destino: ${bucket.label}`, filters: withAggregatePeriod(aggregates, filters) });
                    }}
                    items={aggregates.byDestination.map((bucket) => ({
                      key: bucket.key,
                      label: bucket.label,
                      value: bucket.count,
                      displayValue: formatCount(bucket.count),
                      color: DESTINATION_COLORS[bucket.key] ?? "var(--text-secondary)",
                    }))}
                  />
                ) : (
                  <AggregatesFallback load={load} />
                )}
              </section>
            ) : (
              <section className="pat-processes-style-ed6f4287" aria-label="Por vara" data-grafico="por-vara">
                <h3 className="pat-processes-style-80adcb91">
                  Por vara<small className="pat-processes-style-d637c8f2">no período dos últimos 6 meses</small>
                </h3>
                {aggregates ? (
                  aggregates.byCourt.length === 0 ? (
                    <p className="pat-processes-style-bda8d554">Nenhuma ordem no período.</p>
                  ) : (
                    <ProportionBars
                      kind="list"
                      ariaLabel="Ordens judiciais por vara"
                      items={aggregates.byCourt.map((bucket) => ({
                        key: bucket.key,
                        label: bucket.label,
                        value: bucket.count,
                        displayValue: formatCount(bucket.count),
                        color: "var(--color-status-pending)",
                      }))}
                    />
                  )
                ) : (
                  <AggregatesFallback load={load} />
                )}
              </section>
            )}

            <section className="pat-processes-style-ed6f4287" aria-label={isOther ? "Dias no pátio até a saída" : "Dias no pátio até a ordem"} data-grafico="dias-no-patio">
              <h3 className="pat-processes-style-80adcb91">
                {isOther ? "Dias no pátio até a saída" : "Dias no pátio até a ordem"}
                <small className="pat-processes-style-d637c8f2">da entrada à saída</small>
              </h3>
              {aggregates ? (
                <ColumnBars
                  ariaLabel="Saídas por faixa de dias no pátio — filtrar a lista"
                  pressedKey={focus?.key.startsWith("days:") ? focus.key.slice(5) : null}
                  onSelect={(key) => {
                    const bucket = aggregates.byYardDays.find((item) => item.key === key);
                    const filters = yardDaysFilters(key);
                    if (bucket && filters) onFocus({ key: `days:${key}`, label: `${bucket.label} no pátio`, filters: withAggregatePeriod(aggregates, filters) });
                  }}
                  items={aggregates.byYardDays.map((bucket, index) => ({
                    key: bucket.key,
                    label: bucket.label,
                    ariaLabel: `${bucket.label}: ${formatCount(bucket.count)} saída(s) — filtrar a lista`,
                    value: bucket.count,
                    bars: [{ tone: YARD_DAY_TONES[index] ?? "age-critical", value: bucket.count }],
                  }))}
                />
              ) : (
                <AggregatesFallback load={load} />
              )}
            </section>

            {isOther ? (
              <section className="pat-processes-style-ed6f4287" aria-label="De onde saíram" data-grafico="de-onde-sairam">
                <h3 className="pat-processes-style-80adcb91">
                  De onde saíram<small className="pat-processes-style-d637c8f2">pátio de origem</small>
                </h3>
                {aggregates ? (
                  aggregates.byYard.length === 0 ? (
                    <p className="pat-processes-style-bda8d554">Nenhuma saída no período.</p>
                  ) : (
                    <ProportionBars
                      ariaLabel="Saídas por pátio de origem — filtrar a lista pelo pátio"
                      pressedKey={focus?.key.startsWith("yard:") ? focus.key.slice(5) : null}
                      onSelect={(key) => {
                        const bucket = aggregates.byYard.find((item) => item.key === key);
                        if (bucket) onFocus({ key: `yard:${key}`, label: `Saiu de ${bucket.label}`, filters: withAggregatePeriod(aggregates, { yardId: key }) });
                      }}
                      items={aggregates.byYard.map((bucket) => ({ key: bucket.key, label: bucket.label, value: bucket.count, displayValue: formatCount(bucket.count), color: "var(--color-status-info)" }))}
                    />
                  )
                ) : (
                  <AggregatesFallback load={load} />
                )}
              </section>
            ) : null}
          </div>

          <ExitListCard {...props} />
          <ExitQueueNotice queue={queue} otherQueueLink={otherQueueLink} />
        </>
      )}
    </div>
  );
}
