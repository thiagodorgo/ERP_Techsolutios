import { AlertTriangle, Gavel, Inbox, Landmark } from "lucide-react";
import { Fragment, useMemo } from "react";
import type { ReactNode } from "react";

import { ProportionBars } from "../../../../../components/charts";
import { DenseExpandableRow } from "../../../../../components/dense-list";
import type { DenseColumn } from "../../../../../components/dense-list";
import { PageHeader } from "../../../../../components/patterns";
import { usePatiosDashboardSummary } from "../../../dashboard/usePatiosDashboardSummary";
import { NO_SERVER_DATA } from "../../processes.list";
import type { ProcessListItem } from "../../processes.types";
import { useProcessCounts } from "../../useProcesses";
import {
  IndicatorCard,
  indicatorRowClass,
  listIndicatorCounts,
  PROCESSOS_SUBTITLE,
  PROCESSOS_TITLE,
  ProcessListCard,
  ProcessosBanners,
  type ProcessosViewProps,
} from "./ProcessosViewA";

// B-LEG-M01-04 (fatia 04b) — Processos, aparência C · "Fila de trabalho por etapa" (referência aprovada
// `screen-refs/processos-3opcoes.reference.html`, opção C). Quatro blocos de "o que fazer agora", a lista da página
// agrupada pela etapa e uma lateral com a ocupação por pátio (o resumo do painel dos pátios). Os blocos são contagens do
// servidor (uma consulta cada, E-M.3); os grupos contam só as linhas DESTA página e dizem isso. O próximo passo de cada
// processo e a divisão por tipo de veículo não têm endpoint: "Sem dado do servidor".

const HIDDEN_COLUMNS = new Set(["seal", "yard", "sectorUop"]);

type GroupKey = "arrived" | "reception" | "restricted" | "judicial" | "auction" | "release" | "ok";
const GROUPS: readonly { readonly key: GroupKey; readonly label: string; readonly fg: string; readonly bg: string }[] = [
  { key: "arrived", label: "Chegou — registrar a chegada ao pátio", fg: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" },
  { key: "reception", label: "Em recepção — confirmar a entrada", fg: "var(--color-status-warning)", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" },
  { key: "restricted", label: "Com restrição a tratar", fg: "var(--color-status-escalated)", bg: "color-mix(in srgb, var(--color-status-escalated) 12%, var(--surface-panel))" },
  { key: "judicial", label: "Bloqueio judicial — não liberar", fg: "var(--color-status-danger)", bg: "color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))" },
  { key: "auction", label: "Elegíveis a leilão", fg: "var(--color-status-audit)", bg: "color-mix(in srgb, var(--color-status-audit) 12%, var(--surface-panel))" },
  { key: "release", label: "Liberação em andamento", fg: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" },
  { key: "ok", label: "Em custódia, sem pendência aparente", fg: "var(--text-secondary)", bg: "var(--surface-panel-muted)" },
];

/** A etapa de trabalho da linha: a entrega ainda sem chegada registrada e a situação decide primeiro; depois, a restrição ativa registrada. */
export function groupOf(process: ProcessListItem): GroupKey {
  if (process.status === "IN_REMOVAL" && process.delivery) return "arrived";
  switch (process.status) {
    case "RECEPTION":
      return "reception";
    case "JUDICIAL_HOLD":
      return "judicial";
    case "AUCTION_ELIGIBLE":
      return "auction";
    case "RELEASE_IN_PROGRESS":
      return "release";
    default:
      return (process.restrictionAlerts ?? []).length > 0 ? "restricted" : "ok";
  }
}

function cellClass(column: DenseColumn<ProcessListItem>): string | undefined {
  const classes: string[] = [];
  if (column.align === "right") classes.push("dense-col-right");
  if (column.tabular) classes.push("dense-col-tabular");
  return classes.length ? classes.join(" ") : undefined;
}

const sideStyle = { background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 12, padding: "14px 16px", marginBottom: 12 } as const;
const sideTitle = { margin: "0 0 10px", fontSize: 13, fontWeight: 800, color: "var(--text-strong)" } as const;

export function ProcessosViewC(props: ProcessosViewProps) {
  const { headerActions, focus, onFocus, today, items, columns, expandedKey, onToggleRow, renderDetail } = props;
  const specs = useMemo(() => {
    const all = listIndicatorCounts(today);
    return { reception: all.reception, restricted: all.restricted, judicial: all.judicial, auction: all.auction };
  }, [today]);
  const { counts } = useProcessCounts(specs, true, props.countsRevision);
  const dashboard = usePatiosDashboardSummary();

  const visible = columns.filter((column) => !HIDDEN_COLUMNS.has(column.key));
  const colSpan = visible.length + 1;

  const detailOf = (process: ProcessListItem): ReactNode =>
    renderDetail(
      process,
      <p className="pat-ab-detail-note" style={{ margin: "8px 0 0" }}>
        Etapa: <strong>{process.statusLabel}</strong> · Próximo passo: <strong>{NO_SERVER_DATA}</strong>
      </p>,
    );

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
        {GROUPS.map((group) => {
          const rows = items.filter((process) => groupOf(process) === group.key);
          if (rows.length === 0) return null;
          return (
            <Fragment key={group.key}>
              <tr className="users-group-row">
                <td colSpan={colSpan} style={{ color: group.fg }}>
                  {group.label}
                  <span className="users-group-row__n" style={{ background: group.bg, color: group.fg }}>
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
                  detail={expandedKey === process.id ? detailOf(process) : null}
                />
              ))}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );

  const occupancy = dashboard.summary?.occupancy ?? [];

  return (
    <div data-aparencia="C">
      <PageHeader kicker="PÁTIOS" title={PROCESSOS_TITLE} subtitle={PROCESSOS_SUBTITLE} actions={headerActions} />
      <ProcessosBanners {...props} />
      <div className={indicatorRowClass(4, props)} aria-live="polite">
        {props.leadIndicator}
        <IndicatorCard focusKey="reception" label="Confirmar entrada" hint="processos em recepção" icon={Inbox} tone="amber" value={counts.reception} filters={specs.reception} focus={focus} onFocus={onFocus} />
        <IndicatorCard focusKey="restricted" label="Restrição a tratar" hint="em pátio, com restrição ativa" icon={AlertTriangle} tone="orange" value={counts.restricted} filters={specs.restricted} focus={focus} onFocus={onFocus} />
        <IndicatorCard focusKey="judicial" label="Bloqueio judicial" hint="só sai com ordem judicial" icon={Gavel} tone="red" value={counts.judicial} filters={specs.judicial} focus={focus} onFocus={onFocus} />
        <IndicatorCard focusKey="auction" label="Elegíveis a leilão" hint="prazo de leilão alcançado" icon={Landmark} tone="violet" value={counts.auction} filters={specs.auction} focus={focus} onFocus={onFocus} />
        {props.extraIndicator}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 280px", gap: 14, alignItems: "start" }}>
        <div style={{ minWidth: 0 }}>
          <ProcessListCard {...props} table={table} />
        </div>
        <aside aria-label="Resumo por pátio">
          <section style={sideStyle} aria-label="Por pátio · ocupação">
            <h3 style={sideTitle}>Por pátio · ocupação</h3>
            {dashboard.denied ? (
              <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>Acesso não permitido.</p>
            ) : occupancy.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>{dashboard.loading || !dashboard.loaded ? "Carregando…" : NO_SERVER_DATA}</p>
            ) : (
              <ProportionBars
                ariaLabel="Ocupação de cada pátio — filtrar a lista pelo pátio"
                pressedKey={focus?.key.startsWith("yard:") ? focus.key.slice(5) : null}
                onSelect={(yardId) => {
                  const yard = occupancy.find((item) => item.yardId === yardId);
                  if (yard) onFocus({ key: `yard:${yard.yardId}`, label: `Pátio ${yard.yardName}`, filters: { yardId: yard.yardId } });
                }}
                items={occupancy.map((yard) => ({
                  key: yard.yardId,
                  label: yard.yardName,
                  value: yard.totalSpots > 0 ? yard.occupiedSpots / yard.totalSpots : null,
                  displayValue: `${yard.occupiedSpots} de ${yard.totalSpots} vagas`,
                  color: "var(--color-status-info)",
                }))}
              />
            )}
          </section>
          <section style={sideStyle} aria-label="Por tipo de veículo">
            <h3 style={sideTitle}>Por tipo de veículo</h3>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>{NO_SERVER_DATA}</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
