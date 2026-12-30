import { CalendarDays, CarFront, HandCoins, Building2, RefreshCw } from "lucide-react";
import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../components/dense-list";
import { formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../components/patterns";
import { Skeleton } from "../../components/ui";
import { usePermissions } from "../../providers/PermissionProvider";
import { FinancePrintPortal } from "../finance/accounts/FinancePrintPortal";
import { ActionAlerts, ActiveFilterChips, ExportButton, FiltersButton, PrintButton, ProcessReportStyles } from "../process-reports/pages/ProcessMovementsPage";
import { canExportProcessReport } from "../process-reports/process-reports.service";
import { useOnline } from "../report-common/useOnline";
import { FilterSelect, useNarrowScreen } from "../stock-custody/pages/StockCustodyPage";
import { BillingDetail, BillingMonths, formatInstantDay, formatMoney, integer, nameOf, vehicleName, vehicles, yardsLabel } from "./BillingReportPage";
import { BillingViewTabs } from "./BillingServices";
import { businessToday, dailiesFiltersFromSearch, searchForDailies, searchForServices, searchFromFilters } from "./billing-report.service";
import type { BillingFilters, BillingItem, BillingReport, BillingScopes, BillingStatus } from "./billing-report.types";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { useBillingReport } from "./useBillingReport";

/** "Diárias do mês": as diárias cobradas na competência, por veículo. Todo número vem do servidor. */
export function BillingDailiesPage() {
  const { permissions } = usePermissions();
  const [params, setParams] = useSearchParams();
  const today = businessToday();
  const filters = useMemo(() => dailiesFiltersFromSearch(params, today), [params, today]);
  const model = useBillingReport(filters, today);
  const online = useOnline();
  const compact = useNarrowScreen();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  useEffect(() => setExpandedKey(null), [filters]);
  const go = (next: BillingFilters) => setParams(searchForDailies(next, today), { replace: true });
  return (
    <BillingDailiesContent
      {...model} online={online} permissions={permissions} filters={filters} today={today} compact={compact} filtersOpen={filtersOpen} expandedKey={expandedKey}
      onFilters={(change) => go({ ...filters, ...change, offset: 0 })} onPage={(offset) => go({ ...filters, offset })}
      onToggleFilters={() => setFiltersOpen((open) => !open)} onExpand={(key) => setExpandedKey((current) => (current === key ? null : key))}
      onRetry={() => void model.refresh()} onExport={(format) => void model.runExport(format)} onPrint={() => void model.runPrint()}
      onView={(view) => {
        const month = { ...filters, competence: undefined, offset: 0 };
        if (view === "revenue") setParams(searchFromFilters(month, today), { replace: true });
        if (view === "services") setParams(searchForServices(month, today), { replace: true });
      }}
    />
  );
}

export type BillingDailiesContentProps = {
  readonly status: BillingStatus;
  readonly list: BillingReport | null;
  readonly chart: BillingReport | null;
  readonly scopes: BillingScopes;
  readonly stale: boolean;
  readonly online: boolean;
  readonly updatedAt: string | null;
  readonly errorDetail: string | null;
  readonly permissions: readonly string[];
  readonly filters: BillingFilters;
  readonly today: string;
  readonly compact?: boolean;
  readonly filtersOpen: boolean;
  readonly expandedKey: string | null;
  readonly exportState: ReportActionState;
  readonly printState: ReportActionState;
  readonly printReport: BillingReport | null;
  readonly onPrint: () => void;
  readonly clearPrint: () => void;
  readonly onFilters: (change: Partial<BillingFilters>) => void;
  readonly onPage: (offset: number) => void;
  readonly onToggleFilters: () => void;
  readonly onExpand: (key: string) => void;
  readonly onRetry: () => void;
  readonly onExport: (format: "csv" | "xlsx") => void;
  readonly onView: (view: "revenue" | "services" | "dailies") => void;
};

export function BillingDailiesContent(props: BillingDailiesContentProps) {
  const { status, list, filters, today } = props;
  const forbidden = status === "forbidden";
  const monthOf = (from: string) => from.slice(0, 7);
  const actions = (
    <div className="process-report-actions">
      <label className="pat-filter-field" style={{ margin: 0 }}>
        <span className="sr-only">Competência</span>
        <input type="month" aria-label="Competência" value={filters.competence} max={today.slice(0, 7)} onChange={(event) => { if (event.target.value) props.onFilters({ competence: event.target.value }); }} />
      </label>
      <FiltersButton open={props.filtersOpen} onToggle={props.onToggleFilters} />
      {props.online ? <PrintButton total={list?.total ?? 0} status={status} state={props.printState} onPrint={props.onPrint} /> : null}
      {canExportProcessReport(props.permissions) && props.online ? <ExportButton total={list?.total ?? 0} status={status} state={props.exportState} onExport={props.onExport} /> : null}
    </div>
  );
  const time = formatClockTime(list ? props.updatedAt : null);
  return (
    <section className="page-stack process-reports-page" data-screen="billing-dailies" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Faturamento" subtitle="As diárias cobradas no mês, veículo a veículo." actions={forbidden ? undefined : actions} />
      {forbidden ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o faturamento." /> : (
        <>
          <BillingViewTabs view="dailies" onView={props.onView} />
          {!props.online ? <div role="status" className="pat-banner pat-banner--warning" data-sem-conexao=""><span>Sem conexão com a internet. Os valores voltam a atualizar quando ela retornar.</span></div> : null}
          {props.filtersOpen ? (
            <div className="pat-filter-card" role="group" aria-label="Filtros das diárias">
              <div className="pat-filter-grid">
                {props.scopes.yards.length > 0 ? <FilterSelect id="dia-patio" label="Pátio" all="Todos os seus pátios" value={filters.yardId} options={props.scopes.yards} onChange={(yardId) => props.onFilters({ yardId })} /> : null}
                {props.scopes.branches.length > 0 ? <FilterSelect id="dia-filial" label="Filial" all="Todas as filiais" value={filters.branchId} options={props.scopes.branches} onChange={(branchId) => props.onFilters({ branchId })} /> : null}
                <button type="button" className="pat-btn" style={{ justifySelf: "start", alignSelf: "end" }} disabled={!filters.yardId && !filters.branchId} onClick={() => props.onFilters({ yardId: undefined, branchId: undefined })}>Limpar filtros</button>
              </div>
            </div>
          ) : null}
          <ActionAlerts exportState={props.exportState} printState={props.printState} />
          {props.printReport ? <DailiesPrint report={props.printReport} filters={filters} scopes={props.scopes} onDone={props.clearPrint} /> : null}
          {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={props.onRetry} /> : time ? (
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>Atualizado às {time} <button type="button" className="pat-link" onClick={props.onRetry}><RefreshCw size={12} aria-hidden="true" /> Atualizar</button></p>
          ) : null}
          <DailiesIndicators {...props} />
          {props.chart ? <BillingMonths filters={filters} today={today} chart={props.chart} caption="diárias por competência · clique num mês para ver" onFilters={(change) => { if (change.from) props.onFilters({ competence: monthOf(change.from) }); }} /> : null}
          <ActiveFilterChips chips={[
            ...(filters.yardId ? [{ key: "patio", label: `Pátio: ${nameOf(props.scopes.yards, filters.yardId)}`, clear: () => props.onFilters({ yardId: undefined }) }] : []),
            ...(filters.branchId ? [{ key: "filial", label: `Filial: ${nameOf(props.scopes.branches, filters.branchId)}`, clear: () => props.onFilters({ branchId: undefined }) }] : []),
          ]} />
          <DailiesList {...props} />
        </>
      )}
    </section>
  );
}

function DailiesIndicators({ list, filters, onFilters, onToggleFilters, filtersOpen }: BillingDailiesContentProps) {
  const color = "var(--color-core-primary)";
  const totals = list?.totals;
  const narrowed = Boolean(filters.yardId || filters.branchId);
  const openFilters = () => { if (!filtersOpen) onToggleFilters(); };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "var(--space-12)" }}>
      <KpiStatCard icon={HandCoins} iconColor={color} iconBg="var(--surface-subtle)" value={formatMoney(totals?.total, list?.currency)} label="Faturado em diárias" hint="com os ajustes" />
      <KpiStatCard icon={CalendarDays} iconColor={color} iconBg="var(--surface-subtle)" value={totals ? integer(totals.days ?? 0) : "—"} label="Diárias" hint="cobradas no mês" />
      <KpiStatCard icon={CarFront} iconColor={color} iconBg="var(--surface-subtle)" value={totals ? integer(totals.processCount) : "—"} label="Veículos" hint={narrowed ? "clique para ver todos os pátios" : "com diária no mês"} ariaLabel="Veículos: ver os de todos os pátios e filiais" pressed={!narrowed} onClick={totals ? () => onFilters({ yardId: undefined, branchId: undefined }) : undefined} />
      <KpiStatCard icon={Building2} iconColor={color} iconBg="var(--surface-subtle)" value={totals ? integer(totals.yardCount) : "—"} label="Pátios" hint={totals ? `diárias em ${yardsLabel(totals.yardCount)}` : undefined} ariaLabel="Pátios: escolher o pátio" pressed={Boolean(filters.yardId)} onClick={totals ? openFilters : undefined} />
    </div>
  );
}

function DailiesList(props: BillingDailiesContentProps) {
  const { list, status, compact, filters, permissions } = props;
  return (
    <section className="ui-card" aria-label="Diárias do mês">
      {list ? <p className="pat-os-count" data-totais="" style={{ margin: "0 0 10px" }}><b>{vehicles(list.totals.processCount)}</b> · faturado <b>{formatMoney(list.totals.total, list.currency)}</b></p> : null}
      {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={8} /></div> : null}
      {status === "error" ? <StatePanel embedded tone="error" title={props.online ? "Não foi possível carregar as diárias" : "Sem conexão"} detail={props.errorDetail ?? (props.online ? "Tente novamente para consultar os dados do servidor." : "Conecte-se à internet para consultar as diárias.")} actions={props.online ? <StatePanelAction label="Tentar novamente" onClick={props.onRetry} /> : undefined} /> : null}
      {status === "empty" ? <StatePanel embedded tone="empty" title="Nenhuma diária neste mês" detail="Mude a competência ou os filtros." /> : null}
      {status === "ready" && list ? (
        <>
          <DenseTable
            rows={list.items} keyForRow={(row) => row.key} sort={null} onSort={() => undefined} expandedKey={props.expandedKey}
            onRowClick={(row) => props.onExpand(row.key)}
            columns={dailiesColumns(list).filter((column) => !compact || COMPACT.has(column.key))}
            cellTitle={(row, key) => cellText(row, key, list)}
            renderDetail={(row) => <BillingDetail row={row} list={list} filters={filters} permissions={permissions} compact={compact} onFilters={props.onFilters} />}
          />
          <TablePager pageSize={list.limit} pageSizeOptions={[list.limit]} onPageSize={() => undefined} rangeLabel={`${integer(list.offset + 1)}–${integer(list.offset + list.items.length)} de ${integer(list.total)}`} canPrev={list.offset > 0} canNext={list.offset + list.items.length < list.total} onPrev={() => props.onPage(Math.max(0, list.offset - list.limit))} onNext={() => props.onPage(list.offset + list.limit)} />
        </>
      ) : null}
    </section>
  );
}

const COMPACT: ReadonlySet<string> = new Set(["plate", "days", "amount"]);

const DAILIES_PRINT_HEADERS = [
  "Entrada", "Saída", "Placa", "Marca", "Modelo", "Tipo Veículo", "Val.Unit.", "Dias", "Val.Total",
];

const DAILIES_PRINT_CSS = `
.billing-dailies-print table { width: 100%; border-collapse: collapse; font-size: 10px; margin-bottom: 12px; }
.billing-dailies-print th, .billing-dailies-print td { border: 1px solid currentColor; padding: 3px 5px; text-align: left; vertical-align: top; }
.billing-dailies-print thead th { font-weight: 700; }
`;

function DailiesPrint({ report, filters, scopes, onDone }: {
  readonly report: BillingReport;
  readonly filters: BillingFilters;
  readonly scopes: BillingScopes;
  readonly onDone: () => void;
}) {
  const scope = [
    filters.competence?.split("-").reverse().join("/"),
    filters.yardId ? "Pátio: " + nameOf(scopes.yards, filters.yardId) : "Todos os seus pátios",
    filters.branchId ? "Filial: " + nameOf(scopes.branches, filters.branchId) : null,
  ].filter(Boolean).join(" · ");
  return (
    <FinancePrintPortal name="billing-dailies" orientation="landscape" onDone={onDone}>
      <section className="billing-dailies-print" aria-label="Folha de diárias do mês">
        <style>{DAILIES_PRINT_CSS}</style>
        <h1>Faturamento mensal de guarda</h1>
        <p>{scope}</p>
        <table>
          <thead><tr>{DAILIES_PRINT_HEADERS.map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{report.items.map((row) => {
            const rates = [...new Set(row.lines.flatMap((line) => line.days && line.unitAmount ? [line.unitAmount] : []))];
            return (
              <tr key={row.key}>
                <td>{formatInstantDay(row.enteredAt)}</td>
                <td>{formatInstantDay(row.exitedAt)}</td>
                <td>{row.plate ?? "—"}</td>
                <td>{row.brand ?? "—"}</td>
                <td>{row.model ?? "—"}</td>
                <td>{row.vehicleTypeName ?? "—"}</td>
                <td>{rates.length ? rates.map((rate) => formatMoney(rate, report.currency)).join(" / ") : "—"}</td>
                <td>{integer(row.days ?? 0)}</td>
                <td>{formatMoney(row.amount, report.currency)}</td>
              </tr>
            );
          })}</tbody>
          <tfoot><tr>
            <th colSpan={7} scope="row">Totais</th>
            <td>{integer(report.totals.days ?? 0)}</td>
            <td>{formatMoney(report.totals.total, report.currency)}</td>
          </tr></tfoot>
        </table>
      </section>
    </FinancePrintPortal>
  );
}

function dailiesColumns(list: BillingReport): DenseColumn<BillingItem>[] {
  const cell = (key: string) => (row: BillingItem) => cellText(row, key, list);
  return [
    { key: "plate", header: "Placa", width: "96px", render: (row) => <span className="pat-mono">{cellText(row, "plate", list)}</span> },
    { key: "vehicle", header: "Marca / modelo", render: cell("vehicle") },
    { key: "yard", header: "Pátio", width: "22%", render: cell("yard") },
    { key: "days", header: "Diárias", width: "96px", align: "right", tabular: true, render: cell("days") },
    { key: "amount", header: "Valor", width: "132px", align: "right", tabular: true, render: (row) => <b>{cellText(row, "amount", list)}</b> },
  ];
}

function cellText(row: BillingItem, key: string, list: BillingReport): string {
  switch (key) {
    case "plate": return row.plate ?? "—";
    case "vehicle": return vehicleName(row);
    case "yard": return row.yardName ?? "—";
    case "days": return row.days === undefined ? "—" : integer(row.days);
    default: return formatMoney(row.amount, list.currency);
  }
}
