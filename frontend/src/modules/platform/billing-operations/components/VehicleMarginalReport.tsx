import { Filter } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { ProportionBars } from "../../../../components/charts/ProportionBars";

import { DenseTable } from "../../../../components/dense-list/DenseTable";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { KpiStatCard, PageHeader } from "../../../../components/patterns";
import { centsBRL as money, countText, percentText } from "../billing-ops.money";
import type { VehicleDirectMarginReportRow, VehicleMarginReport, VehicleMarginReportRow } from "../vehicle-collection.service";

const monthFormat = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "numeric", timeZone: "UTC" });
const monthLabel = (month: string) => monthFormat.format(new Date(`${month}-02T00:00:00Z`));
const rowKey = (row: VehicleMarginReportRow) => `${row.month}:${row.yardId ?? ""}`;

const directState = { reconciling: "Em conciliação", received: "Recebida", disputed: "Em contestação" } as const;

const directColumns = (): DenseColumn<VehicleDirectMarginReportRow>[] => [
  { key: "month", header: "Competência", render: row => monthLabel(row.month), width: "19%" },
  { key: "yard", header: "Pátio", render: row => row.yardName, width: "20%" },
  { key: "original", header: "Original", render: row => money(row.originalMarginCents), width: "12%", align: "right", tabular: true },
  { key: "adjustment", header: "Ajustes", render: row => money(row.adjustmentCents), width: "12%", align: "right", tabular: true },
  { key: "received", header: "Recebida", render: row => money(row.receivedMarginCents), width: "13%", align: "right", tabular: true },
  { key: "state", header: "Situação", render: row => directState[row.state], width: "24%" },
];

type FilterBy = "all" | "estimated" | "unestimated";

export function VehicleMarginalReport({ report, organization, showValues, toolbar, actions }: {
  report: VehicleMarginReport;
  organization: string;
  showValues: boolean;
  toolbar?: ReactNode;
  actions?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [expandedDirect, setExpandedDirect] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [yard, setYard] = useState("");
  const [month, setMonth] = useState("");
  const [filter, setFilter] = useState<FilterBy>("all");
  const directRows = showValues ? report.directRows ?? [] : [];
  const reportRows = [...report.rows, ...directRows];
  const filteredDirect = directRows.filter(row => (!yard || row.yardId === yard) && (!month || row.month === month));
  const months = [...new Set(reportRows.map((row) => row.month))].sort((a, b) => b.localeCompare(a));
  const outsideMonths = [...new Set(report.rows.map(row => row.month))].sort((a, b) => b.localeCompare(a));
  const yards = new Map(reportRows.filter((row) => row.yardId !== null)
    .map((row) => [row.yardId ?? "", row.yardName ?? "Pátio sem nome cadastrado"]));
  const matching = report.rows.filter((row) => (!yard || row.yardId === yard) && (!month || row.month === month));
  const rows = matching.filter((row) => filter === "all" || (row.estimatedMarginCents != null) === (filter === "estimated"))
    .sort((a, b) => b.month.localeCompare(a.month) || (a.yardName ?? "").localeCompare(b.yardName ?? "", "pt-BR"));
  const totalCount = matching.reduce((total, row) => total + row.count, 0);
  const scopeTotal = report.scopeTotals?.find(total => total.month === (month || null) && total.yardId === (yard || null)) ?? report.emptyScopeTotal;
  const directTotal = report.directScopeTotals?.find(total => total.month === (month || null) && total.yardId === (yard || null));
  const columns: DenseColumn<VehicleMarginReportRow>[] = useMemo(() => [
    { key: "month", header: "Competência", render: (row) => monthLabel(row.month), width: "18%" },
    { key: "yard", header: "Pátio", render: (row) => row.yardName ?? "—", width: showValues ? "26%" : "54%" },
    { key: "count", header: "Pagamentos", render: (row) => countText(row.count), align: "right", tabular: true },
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
        <KpiStatCard label="Pagamentos por fora" value={countText(totalCount)} pressed={filter === "all"} onClick={() => setFilter("all")} />
        {showValues ? <>
          <KpiStatCard label="Recebido por fora" value={money(scopeTotal?.receivedCents)} pressed={filter === "all"} onClick={() => setFilter("all")} />
          <KpiStatCard label="Margem estimada" value={money(scopeTotal?.estimatedMarginCents)} hint="Não cobrada" pressed={filter === "estimated"}
            onClick={() => setFilter(filter === "estimated" ? "all" : "estimated")} />
          <KpiStatCard label="Sem percentual" value={countText(matching.filter((row) => row.estimatedMarginCents == null).reduce((sum, row) => sum + row.count, 0))}
            pressed={filter === "unestimated"} onClick={() => setFilter(filter === "unestimated" ? "all" : "unestimated")} />
        </> : null}
      </div>
      {outsideMonths.length ? <div className="cb-panel vehicle-collection-chart">
        <h2 className="cb-card__title">Pagamentos por competência</h2>
        <ProportionBars ariaLabel="Pagamentos por competência" pressedKey={month}
          onSelect={(value) => setMonth(month === value ? "" : value)}
          items={outsideMonths.slice(0, 4).map((value) => {
            const count = report.rows.filter((row) => row.month === value && (!yard || row.yardId === yard))
              .reduce((sum, row) => sum + row.count, 0);
            return { key: value, label: monthLabel(value), value: count, displayValue: countText(count), color: "var(--tela-info)" };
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
      {filteredDirect.length ? <div className="cb-panel vehicle-margin-stripe">
        <div className="cb-panel__toolbar"><h2 className="cb-card__title">Margem Stripe</h2></div>
        {directTotal ? <div className="pat-kpi-row pat-kpi-row--auto">
          <KpiStatCard label="Margem original" value={money(directTotal.originalMarginCents)} />
          <KpiStatCard label="Margem líquida" value={money(directTotal.netMarginCents)} />
          <KpiStatCard label="Margem recebida" value={money(directTotal.receivedMarginCents)} />
          <KpiStatCard label="Em conciliação" value={money(directTotal.pendingMarginCents)} />
          <KpiStatCard label="Em contestação" value={money(directTotal.disputedMarginCents)} />
        </div> : null}
        <DenseTable columns={directColumns()} rows={filteredDirect} keyForRow={row => row.receiptRef} sort={null} onSort={() => {}}
          expandedKey={expandedDirect} onRowClick={row => setExpandedDirect(expandedDirect === row.receiptRef ? null : row.receiptRef)}
          renderDetail={row => <dl className="pat-ab-detail-grid">
            <div><dt>Serviço aplicado</dt><dd>{money(row.serviceCents)}</dd></div>
            <div><dt>Percentual da guia</dt><dd>{percentText(row.ratePercent)}</dd></div>
            <div><dt>Tarifa de processamento</dt><dd>{money(row.processingFeeCents)}</dd></div>
            <div><dt>Recibo</dt><dd>{row.receiptRef.replace(/^vehicle-receipt:/, "")}</dd></div>
          </dl>} />
      </div> : null}
    </section>
  );
}
