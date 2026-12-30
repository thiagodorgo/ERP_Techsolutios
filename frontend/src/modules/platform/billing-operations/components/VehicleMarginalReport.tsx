import { Filter } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { ProportionBars } from "../../../../components/charts/ProportionBars";

import { DenseTable } from "../../../../components/dense-list/DenseTable";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { KpiStatCard, PageHeader } from "../../../../components/patterns";
import type { VehicleMarginReport, VehicleMarginReportRow } from "../vehicle-collection.service";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const number = new Intl.NumberFormat("pt-BR");
const monthFormat = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "numeric", timeZone: "UTC" });
const money = (cents: number | null | undefined) => cents == null ? "—" : brl.format(cents / 100);
const monthLabel = (month: string) => monthFormat.format(new Date(`${month}-02T00:00:00Z`));
const rowKey = (row: VehicleMarginReportRow) => `${row.month}:${row.yardId ?? ""}`;

type FilterBy = "all" | "estimated" | "unestimated";

export function VehicleMarginalReport({ report, organization, showValues, toolbar, actions }: {
  report: VehicleMarginReport;
  organization: string;
  showValues: boolean;
  toolbar?: ReactNode;
  actions?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [yard, setYard] = useState("");
  const [month, setMonth] = useState("");
  const [filter, setFilter] = useState<FilterBy>("all");
  const months = [...new Set(report.rows.map((row) => row.month))].sort((a, b) => b.localeCompare(a));
  const yards = new Map(report.rows.filter((row) => row.yardId !== null)
    .map((row) => [row.yardId ?? "", row.yardName ?? "Pátio sem nome cadastrado"]));
  const matching = report.rows.filter((row) => (!yard || row.yardId === yard) && (!month || row.month === month));
  const rows = matching.filter((row) => filter === "all" || (row.estimatedMarginCents != null) === (filter === "estimated"))
    .sort((a, b) => b.month.localeCompare(a.month) || (a.yardName ?? "").localeCompare(b.yardName ?? "", "pt-BR"));
  const totalCount = matching.reduce((total, row) => total + row.count, 0);
  const totalReceived = matching.reduce((total, row) => total + (row.receivedCents ?? 0), 0);
  const estimated = matching.every((row) => row.estimatedMarginCents != null)
    ? matching.reduce((total, row) => total + (row.estimatedMarginCents ?? 0), 0) : null;
  const columns: DenseColumn<VehicleMarginReportRow>[] = useMemo(() => [
    { key: "month", header: "Competência", render: (row) => monthLabel(row.month), width: "18%" },
    { key: "yard", header: "Pátio", render: (row) => row.yardName ?? "—", width: showValues ? "26%" : "54%" },
    { key: "count", header: "Pagamentos", render: (row) => number.format(row.count), align: "right", tabular: true },
    ...(showValues ? [
      { key: "received", header: "Recebido", render: (row: VehicleMarginReportRow) => money(row.receivedCents), align: "right" as const, tabular: true },
      { key: "estimate", header: "Estimativa", render: (row: VehicleMarginReportRow) => money(row.estimatedMarginCents), align: "right" as const, tabular: true },
    ] : []),
  ], [showValues]);
  return (
    <section className="cb-view vehicle-collection-page">
      <PageHeader kicker="COBRANÇA" title="Margem de veículos" subtitle={organization}
        actions={<>{actions}<button className="pat-btn" type="button" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
          <Filter size={15} aria-hidden /> Filtrar
        </button></>} />
      <div className="pat-kpi-row pat-kpi-row--4">
        <KpiStatCard label="Pagamentos por fora" value={number.format(totalCount)} pressed={filter === "all"} onClick={() => setFilter("all")} />
        {showValues ? <>
          <KpiStatCard label="Recebido por fora" value={money(totalReceived)} pressed={filter === "all"} onClick={() => setFilter("all")} />
          <KpiStatCard label="Margem estimada" value={money(estimated)} hint="Não cobrada" pressed={filter === "estimated"}
            onClick={() => setFilter(filter === "estimated" ? "all" : "estimated")} />
          <KpiStatCard label="Sem percentual" value={number.format(matching.filter((row) => row.estimatedMarginCents == null).reduce((sum, row) => sum + row.count, 0))}
            pressed={filter === "unestimated"} onClick={() => setFilter(filter === "unestimated" ? "all" : "unestimated")} />
        </> : null}
      </div>
      {months.length ? <div className="cb-panel vehicle-collection-chart">
        <h2 className="cb-card__title">Pagamentos por competência</h2>
        <ProportionBars ariaLabel="Pagamentos por competência" pressedKey={month}
          onSelect={(value) => setMonth(month === value ? "" : value)}
          items={months.slice(0, 4).map((value) => {
            const count = report.rows.filter((row) => row.month === value && (!yard || row.yardId === yard))
              .reduce((sum, row) => sum + row.count, 0);
            return { key: value, label: monthLabel(value), value: count, displayValue: number.format(count), color: "var(--tela-info)" };
          })} />
      </div> : null}
      {showFilters ? (
        <div className="cb-panel cb-panel__toolbar">
          <label>Competência{" "}<select className="ui-input" value={month} onChange={(event) => setMonth(event.target.value)}>
            <option value="">Todas</option>
            {months.map((value) => <option key={value} value={value}>{monthLabel(value)}</option>)}
          </select></label>
          <label>Pátio{" "}<select className="ui-input" value={yard} onChange={(event) => setYard(event.target.value)}>
            <option value="">Todos</option>
            {[...yards].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
        </div>
      ) : null}
      <div className="cb-panel">
        <div className="cb-panel__toolbar">
          <h2 className="cb-card__title">Recebimentos por fora</h2>
          {toolbar}
          {filter !== "all" || yard || month ? (
            <button type="button" className="pat-btn" onClick={() => { setFilter("all"); setMonth(""); setYard(""); }}>Limpar filtros</button>
          ) : null}
        </div>
        {rows.length ? <DenseTable columns={columns} rows={rows} keyForRow={rowKey} sort={null} onSort={() => {}} cellTitle={(row, key) => key === "yard" ? row.yardName : undefined}
          expandedKey={expanded} onRowClick={(row) => setExpanded(expanded === rowKey(row) ? null : rowKey(row))}
          renderDetail={(row) => <dl className="pat-ab-detail-grid">
            <div><dt>Situação</dt><dd>Não cobrada</dd></div>
            <div><dt>Origem</dt><dd>Recebimento por fora</dd></div>
            {showValues ? <div><dt>Versão do percentual</dt><dd>{row.rateVersion ?? "—"}</dd></div> : null}
          </dl>} /> : <p className="cb-state__detail" role="status">Sem recebimentos para este recorte.</p>}
      </div>
    </section>
  );
}
