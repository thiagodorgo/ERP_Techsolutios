import { Building2, CarFront, HandCoins } from "lucide-react";
import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../components/charts/ProportionBars";
import { DenseTable, type DenseColumn } from "../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../components/patterns";
import { Skeleton } from "../../components/ui";
import { usePermissions } from "../../providers/PermissionProvider";
import { formatDay } from "../process-reports/components/ProcessReportPrint";
import { ActionAlerts, ActiveFilterChips, ExportButton, FiltersButton, PeriodSelect, PrintButton, ProcessReportStyles } from "../process-reports/pages/ProcessMovementsPage";
import { canExportProcessReport } from "../process-reports/process-reports.service";
import { FilterSelect, useNarrowScreen } from "../stock-custody/pages/StockCustodyPage";
import { BillingDetail, BillingMonths, formatInstantDay, formatMoney, integer, nameOf, periodOf, UpdatedLine, vehicleName, vehicles, yardsLabel } from "./BillingReportPage";
import { businessToday, defaultPeriod, fetchBillingScopes, searchForDailies, searchForServices, searchFromFilters, serviceFiltersFromSearch, type BillingServiceOption } from "./billing-report.service";
import type { BillingFilters, BillingItem, BillingReport, BillingScopes } from "./billing-report.types";
import { useBillingReport } from "./useBillingReport";
import { useBillingServices } from "./useBillingServices";

export type BillingView = "revenue" | "services" | "dailies";

// Em tela estreita o nome do serviço ganha a linha inteira, e barra e valor vão embaixo; nada sai do cartão.
const NARROW_CSS = `@media (max-width: 640px) {
[data-screen="billing-services"] .pat-page-header > div:first-child { min-width: 0; flex-basis: 100%; }
[data-screen="billing-services"] .pat-filter-grid { grid-template-columns: minmax(0, 1fr); }
[data-screen="billing-services"] .pat-ab-detail-grid { grid-template-columns: minmax(0, 1fr) !important; }
[data-screen="billing-services"] .pat-ab-table th, [data-screen="billing-services"] .pat-ab-row td { padding-inline: 6px; }
[data-screen="billing-services"] .pat-ab-detail-field { flex-wrap: wrap; }
[data-screen="billing-services"] .pat-ab-detail-val { flex: 1 1 100%; }
[data-screen="billing-services"] .ui-proportion-bars__row { flex-wrap: wrap; }
[data-screen="billing-services"] .ui-proportion-bars__label { width: 100%; }
}`;

const VIEWS: readonly { readonly key: BillingView; readonly label: string }[] = [{ key: "revenue", label: "Faturamento" }, { key: "services", label: "Serviços por veículo" }, { key: "dailies", label: "Diárias do mês" }];

export function BillingViewTabs({ view, onView }: { readonly view: BillingView; readonly onView: (view: BillingView) => void }) {
  return (
    <div className="pat-os-tabs" role="tablist" aria-label="O que consultar" style={{ justifySelf: "start", alignSelf: "flex-start" }}>
      {VIEWS.map((tab) => <button key={tab.key} type="button" role="tab" aria-selected={view === tab.key} className={view === tab.key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => onView(tab.key)}>{tab.label}</button>)}
    </div>
  );
}

/** "Serviços por veículo": escolhe o serviço cobrado e vê os veículos que o receberam. Todo número vem do servidor. */
export function BillingServicesPage() {
  const [params, setParams] = useSearchParams();
  const today = businessToday();
  const filters = useMemo(() => serviceFiltersFromSearch(params, today), [params, today]);
  const services = useBillingServices(filters);
  // Pátios e filiais do acesso da pessoa: para filtrar, dizer o filtro ligado e escrever o papel.
  const [scopes, setScopes] = useState<BillingScopes>({ yards: [], branches: [] });
  const tenant = services.tenantKey;
  useEffect(() => {
    let alive = true;
    setScopes({ yards: [], branches: [] });
    void fetchBillingScopes().then((next) => { if (alive) setScopes(next); });
    return () => { alive = false; };
  }, [tenant]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const go = (next: BillingFilters) => setParams(searchForServices(next, today), { replace: true });
  const shell: ShellProps = {
    filters, today, services, scopes, filtersOpen,
    onFilters: (change) => go({ ...filters, ...change, offset: 0 }),
    onPage: (offset) => go({ ...filters, offset }),
    onToggleFilters: () => setFiltersOpen((open) => !open),
    onOpenFilters: () => setFiltersOpen(true),
    onRevenue: (groupBy) => setParams(searchFromFilters({ ...filters, serviceId: undefined, groupBy, offset: 0 }, today), { replace: true }),
    onDailies: () => setParams(searchForDailies({ ...filters, serviceId: undefined, competence: today.slice(0, 7), offset: 0 }, today), { replace: true }),
  };
  return filters.serviceId ? <ServiceResult key={filters.serviceId} {...shell} serviceId={filters.serviceId} /> : <ServiceChoice {...shell} />;
}

type ShellProps = {
  readonly filters: BillingFilters;
  readonly today: string;
  readonly services: ReturnType<typeof useBillingServices>;
  readonly scopes: BillingScopes;
  readonly filtersOpen: boolean;
  readonly onFilters: (change: Partial<BillingFilters>) => void;
  readonly onPage: (offset: number) => void;
  readonly onToggleFilters: () => void;
  readonly onOpenFilters: () => void;
  readonly onRevenue: (groupBy: "vehicle" | "item") => void;
  readonly onDailies: () => void;
};

function Shell({ filters, today, filtersOpen, onFilters, onToggleFilters, onRevenue, onDailies, forbidden, actions, children }: ShellProps & { readonly forbidden: boolean; readonly actions?: React.ReactNode; readonly children: React.ReactNode }) {
  return (
    <section className="page-stack process-reports-page" data-screen="billing-services" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
      <ProcessReportStyles />
      <style>{NARROW_CSS}</style>
      <PageHeader
        kicker="RELATÓRIOS" title="Faturamento" subtitle="Os veículos que receberam um serviço no período e quanto ele faturou em cada um."
        actions={forbidden ? undefined : (
          <div className="process-report-actions">
            <PeriodSelect period={periodOf(filters, today)} onPeriod={({ from, to }) => onFilters({ from, to })} onCustom={filtersOpen ? undefined : onToggleFilters} />
            <FiltersButton open={filtersOpen} onToggle={onToggleFilters} />
            {actions}
          </div>
        )}
      />
      {forbidden ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o faturamento." /> : (
        <>
          <BillingViewTabs view="services" onView={(view) => { if (view === "revenue") onRevenue("vehicle"); else if (view === "dailies") onDailies(); }} />
          {children}
        </>
      )}
    </section>
  );
}

/** Ainda sem serviço escolhido: os serviços cobrados no período, do maior para o menor, cada um clicável. */
function ServiceChoice(props: ShellProps) {
  const { services } = props;
  const options = services.options ? [...services.options].sort((left, right) => Number(right.amount) - Number(left.amount)) : null;
  return (
    <Shell {...props} forbidden={services.failed?.forbidden === true}>
      {props.filtersOpen ? <ServiceFilterCard {...props} /> : null}
      <ActiveFilterChips chips={chips(props)} />
      <section className="ui-card" aria-label="Escolha um serviço">
        <div className="pat-an-card__title" style={{ marginBottom: 10 }}><span>Escolha um serviço</span><small>cobrados no período, com o valor de cada um · clique para ver os veículos</small></div>
        {services.failed ? <StatePanel embedded tone="error" title="Não foi possível carregar os serviços" detail={services.failed.message ?? "Tente novamente para consultar os dados do servidor."} actions={<StatePanelAction label="Tentar novamente" onClick={() => void services.refresh()} />} /> : null}
        {!services.failed && !options ? <div className="pat-skel" data-state="loading"><Skeleton lines={5} /></div> : null}
        {options && options.length === 0 ? <StatePanel embedded tone="empty" title="Nenhum serviço cobrado com estes filtros" detail="Mude o período ou o pátio para ver outros serviços." /> : null}
        {options && options.length > 0 ? (
          <ProportionBars
            ariaLabel="Ver os veículos de um serviço" onSelect={(serviceId) => props.onFilters({ serviceId })}
            items={options.map((option) => ({ key: option.id, label: option.name, value: Number(option.amount), displayValue: formatMoney(option.amount, option.currency), color: "var(--color-core-primary)" }))}
          />
        ) : null}
      </section>
      <HistoryNote />
    </Shell>
  );
}

function ServiceResult(props: ShellProps & { readonly serviceId: string }) {
  const { filters, today, services, serviceId } = props;
  const { permissions } = usePermissions();
  const compact = useNarrowScreen();
  const model = useBillingReport(filters, today);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  useEffect(() => setExpandedKey(null), [filters]);
  const { list, status } = model;
  const name = serviceName(services.options, serviceId, list);
  const forbidden = status === "forbidden" || services.failed?.forbidden === true;
  const retry = () => { void model.refresh(); if (services.failed) void services.refresh(); };
  const actions = (
    <>
      {canExportProcessReport(permissions) ? <ExportButton total={list?.total ?? 0} status={status} state={model.exportState} onExport={(format) => void model.runExport(format)} /> : null}
      <PrintButton total={list?.total ?? 0} status={status} state={services.printState} onPrint={() => void services.runPrint()} />
    </>
  );
  return (
    <Shell {...props} forbidden={forbidden} actions={actions}>
      {props.filtersOpen ? <ServiceFilterCard {...props} /> : null}
      <ActionAlerts exportState={model.exportState} printState={services.printState} />
      {model.stale ? <StaleDataBanner lastUpdatedAt={model.updatedAt} onRetry={retry} /> : <UpdatedLine at={list ? model.updatedAt : null} filters={filters} onRefresh={retry} />}
      <ServiceIndicators {...props} summary={model.summary} />
      {model.chart ? <BillingMonths filters={filters} today={today} onFilters={props.onFilters} chart={model.chart} /> : null}
      {list && list.pendingReviewCount > 0 ? (
        <div role="status" className="pat-banner pat-banner--warning" data-pendencias="">
          <span><b>{integer(list.pendingReviewCount)}</b> {list.pendingReviewCount === 1 ? "item do acervo em revisão fica" : "itens do acervo em revisão ficam"} fora do caixa e do valor faturado.</span>
        </div>
      ) : null}
      <ActiveFilterChips chips={[{ key: "servico", label: name === UNNAMED ? name : `Serviço: ${name}`, clear: () => props.onFilters({ serviceId: undefined }) }, ...chips(props)]} />
      <section className="ui-card" aria-label="Veículos que receberam o serviço">
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", gap: 10, marginBottom: 10 }}>
          <div className="pat-filter-field" style={{ flex: "0 1 280px", minWidth: 0 }}>
            <label htmlFor="fat-servico">Serviço</label>
            <select id="fat-servico" style={{ width: "100%" }} value={serviceId} onChange={(event) => props.onFilters({ serviceId: event.target.value })}>
              {services.options?.some((option) => option.id === serviceId) ? null : <option value={serviceId}>{name}</option>}
              {services.options?.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </div>
          {list ? <span className="pat-os-count" data-totais=""><b>{vehicles(list.totals.processCount)}</b> · faturado <b>{formatMoney(list.totals.total, list.currency)}</b></span> : null}
        </div>
        {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={8} /></div> : null}
        {status === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar os veículos" detail={model.errorDetail ?? "Tente novamente para consultar os dados do servidor."} actions={<StatePanelAction label="Tentar novamente" onClick={retry} />} /> : null}
        {status === "empty" ? <StatePanel embedded tone="empty" title="Nenhum veículo com este serviço nestes filtros" detail="Mude o período, o pátio ou o serviço." /> : null}
        {status === "ready" && list ? (
          <>
            <div className={compact ? undefined : "process-report-table"} style={compact ? { overflowX: "auto", contain: "inline-size" } : undefined}>
              <DenseTable
                rows={list.items} keyForRow={(row) => row.key} sort={null} onSort={() => undefined} expandedKey={expandedKey}
                onRowClick={(row) => setExpandedKey((current) => (current === row.key ? null : row.key))}
                columns={serviceColumns(list).filter((column) => !compact || COMPACT.has(column.key)).map((column) => (compact ? { ...column, width: column.key === "amount" ? "96px" : undefined } : column))}
                cellTitle={(row, key) => cellText(row, key, list)}
                renderDetail={(row) => <BillingDetail row={row} list={list} filters={filters} permissions={permissions} compact={compact} onFilters={props.onFilters} />}
              />
            </div>
            <TablePager pageSize={list.limit} pageSizeOptions={[list.limit]} onPageSize={() => undefined} rangeLabel={`${integer(list.offset + 1)}–${integer(list.offset + list.items.length)} de ${integer(list.total)}`} canPrev={list.offset > 0} canNext={list.offset + list.items.length < list.total} onPrev={() => props.onPage(Math.max(0, list.offset - list.limit))} onNext={() => props.onPage(list.offset + list.limit)} />
          </>
        ) : null}
      </section>
      <HistoryNote />
      {services.printRows ? <ServicePrintPortal rows={services.printRows} subtitle={printSubtitle(props, name)} onDone={services.clearPrint} /> : null}
    </Shell>
  );
}

/** O servidor não leva os registros do sistema antigo para esta visão: dito na tela, para ninguém achar que o total os conta. */
function HistoryNote() {
  return <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>Registros do Sistema antigo não entram nesta consulta por serviço; eles aparecem em Faturamento.</p>;
}

function ServiceIndicators({ filters, summary, onFilters, onOpenFilters, onRevenue }: ShellProps & { readonly summary: BillingReport | null }) {
  const color = "var(--color-core-primary)";
  const totals = summary?.totals;
  const narrowed = Boolean(filters.yardId || filters.branchId);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "var(--space-12)" }}>
      <KpiStatCard icon={HandCoins} iconColor={color} iconBg="var(--surface-subtle)" value={formatMoney(totals?.total, summary?.currency)} label="Faturado" hint="com este serviço, já com os estornos" ariaLabel="Faturado: comparar com os outros itens cobrados" onClick={totals ? () => onRevenue("item") : undefined} />
      <KpiStatCard icon={CarFront} iconColor={color} iconBg="var(--surface-subtle)" value={totals ? integer(totals.processCount) : "—"} label="Veículos" hint={narrowed ? "clique para ver todos os pátios" : "que receberam o serviço"} ariaLabel="Veículos: ver os de todos os pátios e filiais" pressed={!narrowed} onClick={totals ? () => onFilters({ yardId: undefined, branchId: undefined }) : undefined} />
      <KpiStatCard icon={Building2} iconColor={color} iconBg="var(--surface-subtle)" value={totals ? integer(totals.yardCount) : "—"} label="Pátios" hint={totals ? `serviço cobrado em ${yardsLabel(totals.yardCount)}` : undefined} ariaLabel="Pátios: escolher o pátio" pressed={Boolean(filters.yardId)} onClick={totals ? onOpenFilters : undefined} />
    </div>
  );
}

function ServiceFilterCard({ filters, today, scopes, onFilters }: ShellProps) {
  const range = (from: string, to: string) => { if (from && to && from <= to) onFilters({ from, to }); };
  const standard = defaultPeriod(today);
  return (
    <div className="pat-filter-card" id="rel-filtros" role="group" aria-label="Filtros dos serviços">
      <div className="pat-filter-grid">
        <div className="pat-filter-field"><label htmlFor="fat-de">De</label><input id="fat-de" type="date" value={filters.from} max={filters.to} onChange={(event) => range(event.target.value, filters.to)} /></div>
        <div className="pat-filter-field"><label htmlFor="fat-ate">Até</label><input id="fat-ate" type="date" value={filters.to} min={filters.from} onChange={(event) => range(filters.from, event.target.value)} /></div>
        {scopes.yards.length > 0 ? <FilterSelect id="fat-patio" label="Pátio" all="Todos os seus pátios" value={filters.yardId} options={scopes.yards} onChange={(yardId) => onFilters({ yardId })} /> : null}
        {scopes.branches.length > 0 ? <FilterSelect id="fat-filial" label="Filial" all="Todas as filiais" value={filters.branchId} options={scopes.branches} onChange={(branchId) => onFilters({ branchId })} /> : null}
        <button type="button" className="pat-btn" style={{ justifySelf: "start", alignSelf: "end" }} disabled={!filters.yardId && !filters.branchId && filters.from === standard.from && filters.to === standard.to} onClick={() => onFilters({ ...standard, yardId: undefined, branchId: undefined })}>Limpar filtros</button>
      </div>
    </div>
  );
}

function chips({ filters, today, scopes, onFilters }: ShellProps) {
  const standard = defaultPeriod(today);
  const chip = (key: string, label: string | null, clear: Partial<BillingFilters>) => (label === null ? [] : [{ key, label, clear: () => onFilters(clear) }]);
  return [
    ...chip("periodo", filters.from === standard.from && filters.to === standard.to ? null : `${formatDay(filters.from)} a ${formatDay(filters.to)}`, standard),
    ...chip("patio", filters.yardId ? `Pátio: ${nameOf(scopes.yards, filters.yardId)}` : null, { yardId: undefined }),
    ...chip("filial", filters.branchId ? `Filial: ${nameOf(scopes.branches, filters.branchId)}` : null, { branchId: undefined }),
  ];
}

const UNNAMED = "Serviço escolhido";

/** O nome vem da lista de serviços; sem ela, da própria cobrança. */
function serviceName(options: readonly BillingServiceOption[] | null, serviceId: string, list: BillingReport | null): string {
  return options?.find((option) => option.id === serviceId)?.name ?? list?.items[0]?.lines[0]?.description ?? UNNAMED;
}

/** Tela estreita: placa e valor; o resto está no detalhe da linha. */
const COMPACT: ReadonlySet<string> = new Set(["plate", "amount"]);

function serviceColumns(list: BillingReport): DenseColumn<BillingItem>[] {
  const cell = (key: string) => (row: BillingItem) => cellText(row, key, list);
  return [
    { key: "yard", header: "Pátio", width: "20%", render: cell("yard") },
    { key: "entry", header: "Entrada", width: "100px", tabular: true, render: cell("entry") },
    { key: "exit", header: "Saída", width: "100px", tabular: true, render: cell("exit") },
    { key: "plate", header: "Placa", width: "96px", render: (row) => <span className="pat-mono">{cellText(row, "plate", list)}</span> },
    { key: "brand", header: "Marca", render: cell("brand") },
    { key: "model", header: "Modelo", render: cell("model") },
    { key: "amount", header: "Valor", width: "132px", align: "right", tabular: true, render: (row) => <b>{cellText(row, "amount", list)}</b> },
  ];
}

function cellText(row: BillingItem, key: string, list: BillingReport | null): string {
  switch (key) {
    case "yard": return row.yardName ?? "—";
    case "entry": return formatInstantDay(row.enteredAt);
    case "exit": return formatInstantDay(row.exitedAt);
    case "plate": return row.plate ?? "—";
    case "brand": return row.brand ?? "—";
    case "model": return row.model ?? "—";
    default: return formatMoney(row.amount, list?.currency);
  }
}

function printSubtitle({ filters, scopes }: ShellProps, service: string): string {
  return [
    `Serviço: ${service}`, `Período: ${formatDay(filters.from)} a ${formatDay(filters.to)}`,
    filters.yardId ? `Pátio: ${nameOf(scopes.yards, filters.yardId)}` : "Todos os seus pátios",
    ...(filters.branchId ? [`Filial: ${nameOf(scopes.branches, filters.branchId)}`] : []),
  ].join(" · ");
}

/** O molde do "Serviços dos Veículos" do sistema antigo: Pátio, Entrada, Saída, Placa, Marca, Modelo, nessa ordem. */
const PRINT_COLUMNS = [["yard", "Pátio"], ["entry", "Entrada"], ["exit", "Saída"], ["plate", "Placa"], ["brand", "Marca"], ["model", "Modelo"]] as const;
const CELL: React.CSSProperties = { border: "1px solid currentColor", padding: "3px 5px", textAlign: "left", verticalAlign: "top" };

/** Mesma impressão isolada dos relatórios de movimento (`ProcessReportPrintPortal`): só o documento vai para o papel. */
function ServicePrintPortal({ rows, subtitle, onDone }: { readonly rows: readonly BillingItem[]; readonly subtitle: string; readonly onDone: () => void }) {
  useEffect(() => {
    const body = document.body;
    const done = () => { body.classList.remove("dossie-printing"); onDone(); };
    body.classList.add("dossie-printing");
    window.addEventListener("afterprint", done, { once: true });
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
      body.classList.remove("dossie-printing");
    };
  }, [onDone]);
  return createPortal(
    <div className="dossie-print" data-print="billing-services">
      <div className="dossie-print__doc">
        <section className="process-report-print" aria-label="Prévia de impressão: Serviços dos Veículos">
          <h1 style={{ fontSize: 16, margin: "0 0 4px" }}>Serviços dos Veículos</h1>
          <p style={{ fontSize: 11, margin: "0 0 10px" }}>{subtitle}</p>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10 }}>
            <thead><tr>{PRINT_COLUMNS.map(([key, header]) => <th key={key} style={{ ...CELL, fontWeight: 700 }}>{header}</th>)}</tr></thead>
            <tbody>{rows.map((row) => <tr key={row.key}>{PRINT_COLUMNS.map(([key]) => <td key={key} style={CELL}>{cellText(row, key, null)}</td>)}</tr>)}</tbody>
          </table>
        </section>
      </div>
    </div>,
    document.body,
  );
}
