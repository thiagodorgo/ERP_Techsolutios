import { Calendar, Clock, Link2, Printer, Route, Scale } from "lucide-react";
import { Fragment, useMemo } from "react";
import type { ReactNode } from "react";

import { CategoryDonut, ProportionBars } from "../../../../../components/charts";
import { DenseExpandableRow } from "../../../../../components/dense-list";
import type { DenseColumn } from "../../../../../components/dense-list";
import { formatCount } from "../../processes.adapter";
import { destinationFilters, EXIT_INDICATOR_LABELS, exitIndicatorFilters, monthFilters, monthLongLabel } from "../../exit-queue.list";
import type { ExitIndicatorKey } from "../../exit-queue.list";
import type { ProcessListItem } from "../../processes.types";
import { useExitAggregates, useProcessCounts } from "../../useProcesses";
import {
  ExitForbidden,
  exitIndicatorSpecs,
  ExitListCard,
  ExitQueueHeader,
  ExitQueueNotice,
  type ExitQueueViewProps,
  ExitRetry,
  EXIT_QUEUE_COPY,
  NEW_PASSAGE_LABEL,
  NoServerIndicator,
  TERM_PENDING_LABEL,
} from "./ExitQueueViewA";
import { AggregatesFallback, analyticNoteStyle, withAggregatePeriod } from "./ExitQueueViewB";
import { IndicatorCard, ListBanners } from "./processos.shared";
import type { IndicatorTone } from "./processos.shared";

// B-LEG-M01-01 (fatia 01c) — Outros destinos / Ordens judiciais, aparência C · "Fila do que falta depois da saída"
// (referência aprovada `screen-refs/outros-destinos-ordens-judiciais-3opcoes.reference.html`, opção C). Quatro blocos do
// que ainda falta (contagens do servidor, uma consulta cada; bloco sem filtro no servidor fica sem número), a lista da
// página agrupada pelo que falta e uma lateral com os agregados do servidor. Os grupos contam só as linhas DESTA página e
// dizem isso.

type BlockSpec = { readonly key: ExitIndicatorKey | "termPending" | "newPassage"; readonly hint: string; readonly icon: typeof Route; readonly tone: IndicatorTone };

const BLOCKS = {
  other_destinations: [
    { key: "newPassage", hint: "entrada no pátio de destino", icon: Link2, tone: "amber" },
    { key: "termPending", hint: "saída por ordem judicial", icon: Printer, tone: "violet" },
    { key: "week", hint: "pela data da saída", icon: Calendar, tone: "blue" },
    { key: "month", hint: "pela data da saída", icon: Route, tone: "blue" },
  ],
  judicial: [
    { key: "termPending", hint: "entregue sem o termo impresso", icon: Printer, tone: "amber" },
    { key: "month", hint: "pela data da saída", icon: Calendar, tone: "blue" },
    { key: "last90", hint: "pela data da saída", icon: Scale, tone: "violet" },
    { key: "over90", hint: "da entrada até a ordem", icon: Clock, tone: "red" },
  ],
} as const satisfies Readonly<Record<string, readonly BlockSpec[]>>;

const C_BLOCK_LABELS: Partial<Record<string, string>> = { month: "Saídas neste mês", last90: "Nos últimos 90 dias" };

const HIDDEN_COLUMNS = new Set(["yard", "court"]);

function cellClass(column: DenseColumn<ProcessListItem>): string | undefined {
  const classes: string[] = [];
  if (column.align === "right") classes.push("dense-col-right");
  if (column.tabular) classes.push("dense-col-tabular");
  return classes.length ? classes.join(" ") : undefined;
}

/** O grupo da linha: termo judicial ainda não emitido primeiro; depois, o mês da saída. */
function groupKeyOf(process: ProcessListItem): string {
  if (process.exit?.kind === "JUDICIAL" && process.termIssued !== true) return "term";
  return process.exit?.exitAt ? process.exit.exitAt.slice(0, 7) : "sem-data";
}

const sideStyle = { background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 12, padding: "14px 16px", marginBottom: 12 } as const;
const sideTitle = { margin: "0 0 10px", fontSize: 13, fontWeight: 800, color: "var(--text-strong)" } as const;
const DONUT_COLORS = ["var(--color-status-info)", "var(--color-status-audit)", "var(--color-status-warning)", "var(--color-status-danger)", "var(--color-status-pending)"];

export function ExitQueueViewC(props: ExitQueueViewProps) {
  const { queue, headerActions, focus, onFocus, today, denied, error, otherQueueLink, yardId, items, columns, expandedKey, onToggleRow, renderDetail } = props;
  const blocks: readonly BlockSpec[] = BLOCKS[queue];
  const specs = useMemo(() => exitIndicatorSpecs(queue, blocks.map((block) => block.key), today), [queue, blocks, today]);
  const { counts } = useProcessCounts(specs, !denied);
  const { load } = useExitAggregates(queue, yardId, !denied);
  const aggregates = load.status === "ready" ? load.aggregates : null;
  const isOther = queue === "other_destinations";

  const visible = columns.filter((column) => !HIDDEN_COLUMNS.has(column.key));
  const colSpan = visible.length + 1;

  // Grupos na ordem: termo a imprimir, depois os meses da saída do mais recente ao mais antigo (só desta página).
  const groups = useMemo(() => {
    const keys = [...new Set(items.map(groupKeyOf))];
    const months = keys.filter((key) => key !== "term" && key !== "sem-data").sort().reverse();
    return [...(keys.includes("term") ? ["term"] : []), ...months, ...(keys.includes("sem-data") ? ["sem-data"] : [])];
  }, [items]);

  const groupLabel = (key: string): string =>
    key === "term" ? TERM_PENDING_LABEL : key === "sem-data" ? "Sem data de saída" : `Sem pendência · ${monthLongLabel(key)}`;

  const table = (
    <table className="pat-ab-table">
      <colgroup>
        {visible.map((column) => (
          <col key={column.key} style={column.width ? { width: column.width } : undefined} />
        ))}
        <col style={{ width: 40 }} />
      </colgroup>
      <thead>
        <tr>
          {visible.map((column) => (
            <th key={column.key} scope="col" className={cellClass(column)}>
              {column.header}
            </th>
          ))}
          <th scope="col" aria-label="Abrir detalhe" />
        </tr>
      </thead>
      <tbody>
        {groups.map((group) => {
          const rows = items.filter((process) => groupKeyOf(process) === group);
          return (
            <Fragment key={group}>
              <tr className="users-group-row">
                <td colSpan={colSpan} style={{ color: group === "term" ? "var(--color-status-warning)" : "var(--text-secondary)" }}>
                  {groupLabel(group)}
                  <span className="users-group-row__n" style={{ background: "var(--surface-panel-muted)", color: "var(--text-strong)" }}>
                    {rows.length}
                  </span>
                  <small>nesta página</small>
                </td>
              </tr>
              {rows.map((process) => (
                <DenseExpandableRow
                  key={process.id}
                  rowKey={process.id}
                  expanded={expandedKey === process.id}
                  colSpan={colSpan}
                  onToggle={() => onToggleRow(process)}
                  cells={visible.map((column) => ({ key: column.key, content: column.render(process), className: cellClass(column) }))}
                  detail={expandedKey === process.id ? renderDetail(process) : null}
                />
              ))}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );

  const blockRow: ReactNode = (
    <div className="pat-kpi-row pat-kpi-row--4" aria-live="polite">
      {blocks.map((block) => {
        if (block.key === "termPending" || block.key === "newPassage" || error) {
          const label = block.key === "termPending" ? TERM_PENDING_LABEL : block.key === "newPassage" ? NEW_PASSAGE_LABEL : C_BLOCK_LABELS[block.key] ?? EXIT_INDICATOR_LABELS[queue][block.key] ?? block.key;
          return <NoServerIndicator key={block.key} label={label} icon={block.icon} tone={block.tone} />;
        }
        return (
          <IndicatorCard
            key={block.key}
            focusKey={block.key}
            label={C_BLOCK_LABELS[block.key] ?? EXIT_INDICATOR_LABELS[queue][block.key] ?? block.key}
            hint={block.hint}
            icon={block.icon}
            tone={block.tone}
            value={counts[block.key]}
            filters={exitIndicatorFilters(queue, block.key, today) ?? {}}
            focus={focus}
            onFocus={onFocus}
          />
        );
      })}
    </div>
  );

  const destinationSegments = aggregates
    ? aggregates.byDestination.slice(0, 5).map((bucket, index) => ({ key: bucket.key, label: bucket.label, count: bucket.count, color: DONUT_COLORS[index] ?? "var(--text-secondary)" }))
    : [];

  return (
    <div data-aparencia="C">
      <ExitQueueHeader queue={queue} actions={denied ? null : headerActions} />
      {denied ? (
        <ExitForbidden queue={queue} />
      ) : (
        <>
          <ListBanners error={null} stale={props.stale} lastUpdatedAt={props.lastUpdatedAt} denied={false} onRetry={props.onRetry} noun={EXIT_QUEUE_COPY[queue].noun} />
          {blockRow}
          <ExitRetry queue={queue} error={error} onRetry={props.onRetry} />
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 280px", gap: 14, alignItems: "start" }}>
            <div style={{ minWidth: 0 }}>
              <ExitListCard {...props} table={table} />
              <ExitQueueNotice queue={queue} otherQueueLink={otherQueueLink} />
            </div>
            <aside aria-label="Resumo da fila">
              {isOther ? (
                <section style={sideStyle} aria-label="Para onde foram">
                  <h3 style={sideTitle}>Para onde foram</h3>
                  {aggregates ? (
                    <CategoryDonut
                      ariaLabel="Saídas por destino — filtrar a lista pelo destino"
                      centerValue={aggregates.total}
                      centerLabel="saídas"
                      segments={destinationSegments}
                      pressedKey={focus?.key.startsWith("dest:") ? focus.key.slice(5) : null}
                      onSelect={(key) => {
                        const bucket = aggregates.byDestination.find((item) => item.key === key);
                        const filters = destinationFilters(key);
                        if (bucket && filters) onFocus({ key: `dest:${key}`, label: `Destino: ${bucket.label}`, filters: withAggregatePeriod(aggregates, filters) });
                      }}
                    />
                  ) : (
                    <AggregatesFallback load={load} />
                  )}
                </section>
              ) : (
                <section style={sideStyle} aria-label="Por vara">
                  <h3 style={sideTitle}>Por vara</h3>
                  {aggregates ? (
                    aggregates.byCourt.length === 0 ? (
                      <p style={analyticNoteStyle}>Nenhuma ordem no período.</p>
                    ) : (
                      <ProportionBars
                        kind="list"
                        ariaLabel="Ordens judiciais por vara"
                        items={aggregates.byCourt.map((bucket) => ({ key: bucket.key, label: bucket.label, value: bucket.count, displayValue: formatCount(bucket.count), color: "var(--color-status-pending)" }))}
                      />
                    )
                  ) : (
                    <AggregatesFallback load={load} />
                  )}
                </section>
              )}
              {isOther ? (
                <section style={sideStyle} aria-label="De onde saíram">
                  <h3 style={sideTitle}>De onde saíram</h3>
                  {aggregates ? (
                    aggregates.byYard.length === 0 ? (
                      <p style={analyticNoteStyle}>Nenhuma saída no período.</p>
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
              ) : (
                <section style={sideStyle} aria-label="Por mês">
                  <h3 style={sideTitle}>Por mês</h3>
                  {aggregates ? (
                    <ProportionBars
                      ariaLabel="Ordens judiciais por mês — filtrar a lista pelo mês"
                      pressedKey={focus?.key.startsWith("month:") ? focus.key.slice(6) : null}
                      onSelect={(month) => {
                        const filters = monthFilters(month);
                        if (filters) onFocus({ key: `month:${month}`, label: `Saídas em ${monthLongLabel(month)}`, filters });
                      }}
                      items={aggregates.monthlySeries.map((point) => ({ key: point.month, label: monthLongLabel(point.month), value: point.judicial, displayValue: formatCount(point.judicial), color: "var(--color-status-pending)" }))}
                    />
                  ) : (
                    <AggregatesFallback load={load} />
                  )}
                </section>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
