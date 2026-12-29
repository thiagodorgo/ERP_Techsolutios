import { ColumnBars } from "../../../../components/charts";
import { formatCents } from "../fiscal-documents.labels";
import type { FiscalDaily } from "../fiscal-documents.types";
import { CHART_MAX_DAYS } from "../fiscal-filter";
import type { FiscalDocumentsViewModel } from "./fiscal-documents.shared";

// B-LEG-M07-07 (07c) — "Emissões por dia": quantidade por dia civil, contada pelo servidor com o filtro da lista. Clicar
// num dia filtra a lista por ele; clicar de novo tira o dia.

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const civil = (day: string) => day.split("-").reverse().join("/");
const notes = (count: number) => `${count} ${count === 1 ? "nota" : "notas"}`;

function dayLabel(date: string, index: number): string {
  const [, month, day] = date.split("-");
  return index === 0 || day === "01" ? `${Number(day)}\n${MONTHS[Number(month) - 1]}` : String(Number(day));
}

export function dailyTrend({ totalItems, previous }: FiscalDaily): string {
  if (previous.totalItems === 0) return totalItems === 0 ? "sem notas também no período anterior" : "nenhuma nota no período anterior";
  const change = Math.round(((totalItems - previous.totalItems) / previous.totalItems) * 100);
  const before = `período anterior: ${notes(previous.totalItems)}, ${formatCents(previous.totalAmountCents)}`;
  return change === 0 ? `estável · ${before}` : `${change > 0 ? "▲" : "▼"} ${Math.abs(change)}% em quantidade · ${before}`;
}

export function FiscalDailyChart({ model }: { readonly model: FiscalDocumentsViewModel }) {
  const { state, retry } = model.daily;
  const { filter } = model;
  const selected = filter.from && filter.from === filter.to ? filter.from : null;
  const daily = state.status === "ready" ? state.daily : null;
  return (
    <section className="fiscal-dias" aria-label="Emissões por dia">
      <div className="fiscal-dias__head">
        <b>Emissões por dia</b>
        {daily && daily.from ? <span>{`${civil(daily.from)} a ${civil(daily.to)} · ${notes(daily.totalItems)} · ${formatCents(daily.totalAmountCents)}`}</span> : null}
        {daily && daily.from ? <span className="fiscal-dias__trend">{dailyTrend(daily)}</span> : null}
        {daily && daily.totalItems > 0 ? <small>clique num dia para filtrar</small> : null}
      </div>
      {state.status === "loading" ? <div className="pat-skel" aria-busy="true" aria-label="Carregando as emissões por dia" style={{ height: 96 }} /> : null}
      {state.status === "too-long" ? <p className="fiscal-dias__note">{`O gráfico mostra até ${CHART_MAX_DAYS} dias. Escolha um período menor para vê-lo; a lista continua completa.`}</p> : null}
      {state.status === "failed" ? (
        <p className="fiscal-dias__note" role="alert">
          Não foi possível carregar as emissões por dia.{" "}
          <button type="button" className="pat-link" onClick={retry}>
            Carregar de novo
          </button>
        </p>
      ) : null}
      {daily && daily.totalItems === 0 ? <p className="fiscal-dias__note">Nenhuma nota emitida nestes dias com o filtro atual.</p> : null}
      {daily && daily.totalItems > 0 ? (
        <ColumnBars
          ariaLabel="Emissões por dia — clique para filtrar a lista"
          height={104}
          barHeight={56}
          pressedKey={selected}
          onSelect={(day) => model.onFilter({ ...filter, from: selected === day ? "" : day, to: selected === day ? "" : day })}
          items={daily.days.map((day, index) => ({
            key: day.date,
            label: dayLabel(day.date, index),
            ariaLabel: `${civil(day.date)}: ${notes(day.totalItems)}, ${formatCents(day.totalAmountCents)} — filtrar a lista`,
            value: day.totalItems,
            bars: [{ tone: "agenda-today", value: day.totalItems === 0 ? null : day.totalItems }],
          }))}
        />
      ) : null}
    </section>
  );
}
