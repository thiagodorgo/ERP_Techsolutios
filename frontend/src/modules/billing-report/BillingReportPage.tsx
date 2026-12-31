import { CarFront, FilePenLine, HandCoins, RefreshCw, Scale } from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";

import { ColumnBars } from "../../components/charts/DayBars";
import { DenseTable, type DenseColumn } from "../../components/dense-list";
import { DetailProp, formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../components/patterns";
import { Skeleton } from "../../components/ui";
import { usePermissions } from "../../providers/PermissionProvider";
import { formatMoney as formatCurrency } from "../patios/charges/charges.adapter";
import { formatDay } from "../process-reports/components/ProcessReportPrint";
import { ActionAlerts, ActiveFilterChips, DATE_TYPE_LABELS, ExportButton, FiltersButton, PERIOD_PRESETS, PeriodSelect, PrintButton, ProcessReportStyles } from "../process-reports/pages/ProcessMovementsPage";
import { canExportProcessReport, periodRange } from "../process-reports/process-reports.service";
import type { ReportActionState, ReportPeriod } from "../process-reports/process-reports.types";
import { FilterSelect, shortMoney, useNarrowScreen } from "../stock-custody/pages/StockCustodyPage";
import { BILLING_REPORT_NAVIGATION, isReportNavigationVisible, type ReportNavigationOutletContext } from "../navigation/report-navigation.access";
import { businessToday, defaultPeriod, filtersFromSearch, monthPeriod, searchForDailies, searchForServices, searchFromFilters } from "./billing-report.service";
import type { BillingDateBasis, BillingFilters, BillingGroup, BillingItem, BillingLine, BillingReport, BillingScopes, BillingSituation, BillingStatus } from "./billing-report.types";
import { BillingDailiesPage } from "./BillingDailies";
import { BillingServicesPage, BillingViewTabs, type BillingView } from "./BillingServices";
import { useOnline } from "../report-common/useOnline";
import { useReportSessionKey } from "../report-common/useReportSessionKey";
import { RevenuePrint } from "./BillingPrint";
import { useBillingReport } from "./useBillingReport";

type FilterPatch = Partial<Omit<BillingFilters, "limit" | "offset">>;

export function BillingReportPage() {
  const [params] = useSearchParams();
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();
  const sessionKey = useReportSessionKey();
  if (navigation?.navigationLoading) return null;
  if (!isReportNavigationVisible(navigation?.reportSession, BILLING_REPORT_NAVIGATION)) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o faturamento." />;
  }
  if (params.get("visao") === "diarias") return <BillingDailiesPage key={sessionKey} />;
  return params.get("visao") === "servicos" ? <BillingServicesPage key={sessionKey} /> : <BillingVehiclesPage key={sessionKey} />;
}

function BillingVehiclesPage() {
  const { permissions } = usePermissions();
  const [params, setParams] = useSearchParams();
  const today = businessToday();
  const filters = useMemo(() => filtersFromSearch(params, today), [params, today]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const compact = useNarrowScreen();
  const model = useBillingReport(filters, today);
  const online = useOnline();
  const go = (next: BillingFilters) => { setExpandedKey(null); setParams(searchFromFilters(next, today), { replace: true }); };
  return (
    <>
    <BillingReportContent
      {...model} online={online} permissions={permissions} filters={filters} today={today} filtersOpen={filtersOpen} expandedKey={expandedKey} compact={compact}
      onFilters={(change) => go({ ...filters, ...change, offset: 0 })} onPage={(offset) => go({ ...filters, offset })} onToggleFilters={() => setFiltersOpen((open) => !open)}
      onView={(view) => {
        if (view === "services") setParams(searchForServices(filters, today), { replace: true });
        if (view === "dailies") setParams(searchForDailies({ ...filters, competence: today.slice(0, 7), offset: 0 }, today), { replace: true });
      }}
      onService={(serviceId) => setParams(searchForServices({ ...filters, serviceId, offset: 0 }, today), { replace: true })}
      onExpand={(key) => setExpandedKey((current) => (current === key ? null : key))} onRetry={() => void model.refresh()} onExport={(format) => void model.runExport(format)}
      onPrint={() => void model.runPrint()}
    />
    {model.printReport && canExportProcessReport(permissions) ? (
      <RevenuePrint report={model.printReport} filters={filters} scopes={model.scopes} onDone={model.clearPrint} />
    ) : null}
    </>
  );
}

export type BillingReportContentProps = {
  readonly status: BillingStatus;
  /** Lista dos filtros de agora; `null` enquanto carrega ou quando falhou. */
  readonly list: BillingReport | null;
  /** Indicadores: os totais da própria lista, com todos os filtros. */
  readonly summary: BillingReport | null;
  /** Gráfico: os 12 meses com os mesmos filtros, sem o de período. */
  readonly chart: BillingReport | null;
  readonly stale: boolean;
  readonly updatedAt: string | null;
  readonly errorDetail: string | null;
  readonly permissions: readonly string[];
  readonly filters: BillingFilters;
  readonly scopes: BillingScopes;
  readonly today: string;
  readonly filtersOpen: boolean;
  readonly expandedKey: string | null;
  readonly exportState: ReportActionState;
  readonly printState: ReportActionState;
  readonly online: boolean;
  readonly onPrint: () => void;
  /** Tela estreita: ficam placa, veículo, pátio, data e valor; o resto está no detalhe da linha. */
  readonly compact?: boolean;
  readonly onFilters: (change: FilterPatch) => void;
  readonly onPage: (offset: number) => void;
  readonly onToggleFilters: () => void;
  readonly onExpand: (key: string) => void;
  readonly onRetry: () => void;
  readonly onView: (view: BillingView) => void;
  readonly onService: (serviceId: string) => void;
  readonly onExport: (format: "csv" | "xlsx") => void;
};

export function BillingReportContent(props: BillingReportContentProps) {
  const { filters, list, status, today } = props;
  const forbidden = status === "forbidden";
  const actions = (
    <div className="process-report-actions">
      <PeriodSelect period={periodOf(filters, today)} onPeriod={({ from, to }) => props.onFilters({ from, to })} onCustom={props.filtersOpen ? undefined : props.onToggleFilters} />
      <FiltersButton open={props.filtersOpen} onToggle={props.onToggleFilters} />
      {canExportProcessReport(props.permissions) ? (
        <>
          <ExportButton total={list?.total ?? 0} status={status} state={props.exportState} onExport={props.onExport} />
          {props.online ? <PrintButton total={list?.total ?? 0} status={status} state={props.printState} onPrint={props.onPrint} /> : null}
        </>
      ) : null}
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="billing-report" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Faturamento" subtitle="Quanto cada veículo faturou no período, com os itens que formam o valor." actions={forbidden ? undefined : actions} />
      {forbidden ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o faturamento." />
      ) : (
        <>
          <BillingViewTabs view="revenue" onView={props.onView} />
          {props.filtersOpen ? <BillingFilterCard {...props} /> : null}
          <ActionAlerts exportState={props.exportState} printState={props.printState} />
          {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={props.onRetry} /> : <UpdatedLine at={list ? props.updatedAt : null} filters={filters} onRefresh={props.onRetry} />}
          <BillingIndicators {...props} />
          {props.chart ? <BillingMonths {...props} chart={props.chart} /> : null}
          {list && list.pendingReviewCount > 0 ? (
            <div role="status" className="pat-banner pat-banner--warning" data-pendencias="">
              <span>{list.notice} <b>{records(list.pendingReviewCount)}</b> a conferir.</span>
            </div>
          ) : null}
          <ActiveFilterChips chips={activeChips(props)} />
          <BillingList {...props} />
        </>
      )}
    </section>
  );
}

export function UpdatedLine({ at, filters, onRefresh }: { readonly at: string | null; readonly filters: BillingFilters; readonly onRefresh: () => void }) {
  const time = formatClockTime(at);
  if (!time) return null;
  return (
    <p style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>
      <span>De {formatDay(filters.from)} a {formatDay(filters.to)}, pela {DATE_TYPE_LABELS[filters.orderBy]?.toLowerCase()} · Atualizado às {time}</span>
      <button type="button" className="pat-link" onClick={onRefresh}><RefreshCw size={12} aria-hidden="true" /> Atualizar</button>
    </p>
  );
}

const BILLED_HINT: Readonly<Record<BillingDateBasis, string>> = {
  payment: "recebido no período, já com os estornos",
  exit: "cobrado dos veículos que saíram no período",
  entry: "cobrado dos veículos que entraram no período",
};

function BillingIndicators({ filters, summary, onFilters }: BillingReportContentProps) {
  const color = "var(--color-core-primary)";
  const totals = summary?.totals;
  const ring = (on: boolean) => (on ? "var(--color-status-info)" : undefined);
  const byVehicle = filters.groupBy === "vehicle" && filters.withAdjustment === undefined;
  const byItem = filters.groupBy === "item";
  const byYard = filters.groupBy === "yard";
  const adjusted = filters.withAdjustment === true;
  const view = (groupBy: BillingGroup, on: boolean) => () => onFilters({ groupBy: on ? "vehicle" : groupBy });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "var(--space-12)" }}>
      <KpiStatCard icon={HandCoins} iconColor={color} iconBg="var(--surface-subtle)" value={formatMoney(totals?.total, summary?.currency)} label="Faturado" hint={BILLED_HINT[filters.orderBy]} ariaLabel="Faturado: ver por item cobrado" pressed={byItem} border={ring(byItem)} onClick={totals ? view("item", byItem) : undefined} />
      <KpiStatCard icon={CarFront} iconColor={color} iconBg="var(--surface-subtle)" value={totals ? integer(totals.processCount) : "—"} label="Veículos" hint="com valor no período" ariaLabel="Veículos: ver todos, um por linha" pressed={byVehicle} border={ring(byVehicle)} onClick={totals ? () => onFilters({ groupBy: "vehicle", withAdjustment: undefined }) : undefined} />
      <KpiStatCard icon={FilePenLine} iconColor="var(--color-status-warning)" iconBg="var(--surface-subtle)" value={totals ? integer(totals.adjustedProcessCount) : "—"} label="Com ajuste ou estorno" hint="veículos com valor corrigido ou devolvido" pressed={adjusted} border={ring(adjusted)} onClick={totals ? () => onFilters({ withAdjustment: adjusted ? undefined : true }) : undefined} />
      <KpiStatCard icon={Scale} iconColor={color} iconBg="var(--surface-subtle)" value={formatMoney(totals?.average, summary?.currency)} label="Valor médio por veículo" hint={totals ? `em ${yardsLabel(totals.yardCount)}` : undefined} ariaLabel="Valor médio por veículo: ver por pátio" pressed={byYard} border={ring(byYard)} onClick={totals ? view("yard", byYard) : undefined} />
    </div>
  );
}

export function BillingMonths({ filters, chart, today, onFilters, caption }: Pick<BillingReportContentProps, "filters" | "today" | "onFilters"> & { readonly chart: BillingReport; readonly caption?: string }) {
  const selected = chart.months.find(({ competence }) => { const period = monthPeriod(competence, today); return period.from === filters.from && period.to === filters.to; })?.competence ?? null;
  // Em tela estreita o gráfico rola: abre no mês mais recente.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth; }, []);
  return (
    <article className="pat-an-card" data-grafico-meses="">
      <div className="pat-an-card__title"><span>Faturado por mês</span><small>{caption ?? `pela ${DATE_TYPE_LABELS[filters.orderBy]?.toLowerCase()} · clique num mês para filtrar`}</small></div>
      <div ref={scroller} style={{ overflowX: "auto" }}>
        <div style={{ minWidth: 640 }}>
          <ColumnBars
            ariaLabel="Filtrar por mês" height={150} barHeight={92} pressedKey={selected}
            onSelect={(competence) => onFilters(competence === selected ? defaultPeriod(today) : monthPeriod(competence, today))}
            items={chart.months.map(({ competence, total, currency }) => {
              // O número só dá a altura da barra; o valor escrito é o que veio do servidor.
              const height = Number(total);
              return {
                key: competence,
                label: `${monthName(competence, "short")}\n${currency ? shortMoney(total, currency) : decimal(total)}`,
                ariaLabel: `${monthName(competence, "long")}: ${formatMoney(total, currency)} faturados. Filtrar por este mês`,
                bars: [{ tone: height < 0 ? "age-critical" as const : "age-week" as const, value: height === 0 ? null : height }],
              };
            })}
          />
        </div>
      </div>
    </article>
  );
}

const SITUATION_OPTIONS: readonly { readonly id: BillingSituation; readonly name: string }[] = [
  { id: "settled", name: "Quitados" }, { id: "released", name: "Liberados" }, { id: "auctioned", name: "Leiloados" }, { id: "in_custody", name: "Ainda no pátio" },
];
const BASIS_OPTIONS = (["payment", "exit", "entry"] as const).map((id) => ({ id, name: DATE_TYPE_LABELS[id] ?? id }));
const ADJUSTMENT_OPTIONS = [{ id: "sim", name: "Só com ajuste ou estorno" }, { id: "nao", name: "Só sem ajuste nem estorno" }] as const;

function BillingFilterCard({ filters, scopes, today, onFilters }: BillingReportContentProps) {
  const range = (from: string, to: string) => { if (from && to && from <= to) onFilters({ from, to }); };
  return (
    <div className="pat-filter-card" id="rel-filtros" role="group" aria-label="Filtros do faturamento">
      <div className="pat-filter-grid">
        <div className="pat-filter-field"><label htmlFor="fat-de">De</label><input id="fat-de" type="date" value={filters.from} max={filters.to} onChange={(event) => range(event.target.value, filters.to)} /></div>
        <div className="pat-filter-field"><label htmlFor="fat-ate">Até</label><input id="fat-ate" type="date" value={filters.to} min={filters.from} onChange={(event) => range(filters.from, event.target.value)} /></div>
        <div className="pat-filter-field">
          <label htmlFor="fat-data">Data considerada</label>
          <select id="fat-data" value={filters.orderBy} onChange={(event) => onFilters({ orderBy: event.target.value as BillingDateBasis })}>{BASIS_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select>
        </div>
        <FilterSelect id="fat-situacao" label="Situação" all="Todas as situações" value={filters.situation} options={SITUATION_OPTIONS} onChange={(situation) => onFilters({ situation: situation as BillingSituation | undefined })} />
        <FilterSelect id="fat-ajuste" label="Ajuste ou estorno" all="Todos os veículos" value={filters.withAdjustment === undefined ? undefined : filters.withAdjustment ? "sim" : "nao"} options={ADJUSTMENT_OPTIONS} onChange={(value) => onFilters({ withAdjustment: value === undefined ? undefined : value === "sim" })} />
        {scopes.yards.length > 0 ? <FilterSelect id="fat-patio" label="Pátio" all="Todos os seus pátios" value={filters.yardId} options={scopes.yards} onChange={(yardId) => onFilters({ yardId })} /> : null}
        {scopes.branches.length > 0 ? <FilterSelect id="fat-filial" label="Filial" all="Todas as filiais" value={filters.branchId} options={scopes.branches} onChange={(branchId) => onFilters({ branchId })} /> : null}
        <button type="button" className="pat-btn" style={{ justifySelf: "start", alignSelf: "end" }} disabled={searchFromFilters({ ...filters, groupBy: "vehicle", offset: 0 }, today).toString() === ""} onClick={() => onFilters({ ...defaultPeriod(today), orderBy: "payment", situation: undefined, withAdjustment: undefined, yardId: undefined, branchId: undefined })}>Limpar filtros</button>
      </div>
    </div>
  );
}

function activeChips({ filters, scopes, today, onFilters }: BillingReportContentProps) {
  const standard = defaultPeriod(today);
  const chip = (key: string, label: string | null, clear: FilterPatch) => (label === null ? [] : [{ key, label, clear: () => onFilters(clear) }]);
  return [
    ...chip("periodo", filters.from === standard.from && filters.to === standard.to ? null : `${formatDay(filters.from)} a ${formatDay(filters.to)}`, standard),
    ...chip("data", filters.orderBy === "payment" ? null : DATE_TYPE_LABELS[filters.orderBy] ?? null, { orderBy: "payment" }),
    ...chip("situacao", filters.situation ? `Situação: ${nameOf(SITUATION_OPTIONS, filters.situation)}` : null, { situation: undefined }),
    ...chip("ajuste", filters.withAdjustment === undefined ? null : filters.withAdjustment ? "Só com ajuste ou estorno" : "Só sem ajuste nem estorno", { withAdjustment: undefined }),
    ...chip("patio", filters.yardId ? `Pátio: ${nameOf(scopes.yards, filters.yardId)}` : null, { yardId: undefined }),
    ...chip("filial", filters.branchId ? `Filial: ${nameOf(scopes.branches, filters.branchId)}` : null, { branchId: undefined }),
  ];
}

const GROUP_TABS: readonly { readonly key: BillingGroup; readonly label: string }[] = [
  { key: "vehicle", label: "Por veículo" }, { key: "item", label: "Por item cobrado" }, { key: "yard", label: "Por pátio" }, { key: "branch", label: "Por filial" },
];

function BillingList(props: BillingReportContentProps) {
  const { filters, list, status } = props;
  return (
    <section className="ui-card" aria-label="Faturamento do período">
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <div className="pat-os-tabs" role="tablist" aria-label="Como agrupar a lista">
          {GROUP_TABS.map((tab) => (
            <button key={tab.key} type="button" role="tab" aria-selected={filters.groupBy === tab.key} className={filters.groupBy === tab.key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => props.onFilters({ groupBy: tab.key })}>{tab.label}</button>
          ))}
        </div>
        {list ? <span className="pat-os-count" data-totais=""><b>{vehicles(list.totals.processCount)}</b> · faturado <b>{formatMoney(list.totals.total, list.currency)}</b></span> : null}
      </div>
      {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={8} /></div> : null}
      {status === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar o faturamento" detail={props.errorDetail ?? "Tente novamente para consultar os dados do servidor."} actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {status === "empty" ? (
        <StatePanel embedded tone="empty"
          title={filters.offset ? "Nenhum valor faturado nesta página" : "Nenhum valor faturado com estes filtros"}
          detail="Mude o período ou os filtros para consultar outros veículos."
          actions={filters.offset ? <StatePanelAction label="Voltar à primeira página" onClick={() => props.onPage(0)} /> : undefined}
        />
      ) : null}
      {status === "ready" && list ? (
        <>
          <div className={props.compact || filters.groupBy !== "vehicle" ? undefined : "process-report-table"}>
            <DenseTable
              rows={list.items} keyForRow={(row) => row.key} sort={null} onSort={() => undefined} expandedKey={props.expandedKey} onRowClick={(row) => props.onExpand(row.key)}
              columns={billingColumns(filters, list).filter((column) => !props.compact || filters.groupBy !== "vehicle" || COMPACT_KEYS.has(column.key)).map((column) => (props.compact && column.key === "vehicle" ? { ...column, header: "Veículo" } : column))}
              cellTitle={(row, key) => (key === "date" && dates(row).length > 1 ? dates(row).map(formatDay).join(", ") : cellText(row, key, list))}
              renderDetail={(row) => <BillingDetail {...props} row={row} list={list} />}
            />
          </div>
          <TablePager pageSize={list.limit} pageSizeOptions={[list.limit]} onPageSize={() => undefined} rangeLabel={`${integer(list.offset + 1)}–${integer(list.offset + list.items.length)} de ${integer(list.total)}`} canPrev={list.offset > 0} canNext={list.offset + list.items.length < list.total} onPrev={() => props.onPage(Math.max(0, list.offset - list.limit))} onNext={() => props.onPage(list.offset + list.limit)} />
        </>
      ) : null}
    </section>
  );
}

const COMPACT_KEYS: ReadonlySet<string> = new Set(["plate", "vehicle", "yard", "date", "amount"]);
const DATE_HEADER: Readonly<Record<BillingDateBasis, string>> = { payment: "Pagamento", exit: "Saída", entry: "Entrada" };

function billingColumns({ groupBy, orderBy }: BillingFilters, list: BillingReport): DenseColumn<BillingItem>[] {
  const cell = (key: string) => (row: BillingItem) => cellText(row, key, list);
  const amount: DenseColumn<BillingItem> = { key: "amount", header: "Valor", width: "132px", align: "right", tabular: true, render: (row) => <b>{cellText(row, "amount", list)}</b> };
  if (groupBy !== "vehicle") {
    const key = groupBy === "item" ? "description" : groupBy;
    return [{ key, header: groupBy === "item" ? "Item cobrado" : groupBy === "yard" ? "Pátio" : "Filial", render: cell(key) }, { key: "count", header: "Veículos", width: "110px", align: "right", tabular: true, render: cell("count") }, amount];
  }
  return [
    { key: "plate", header: "Placa", width: "96px", render: (row) => <span className="pat-mono">{cellText(row, "plate", list)}</span> },
    { key: "vehicle", header: "Marca / modelo", render: cell("vehicle") },
    { key: "yard", header: "Pátio", width: "18%", render: cell("yard") },
    { key: "fiscal", header: "Nota fiscal", width: "12%", render: cell("fiscal") },
    ...(orderBy === "entry" ? [] : [{ key: "entry", header: "Entrada", width: "100px", tabular: true, render: cell("entry") }]),
    ...(orderBy === "exit" ? [] : [{ key: "exit", header: "Saída", width: "100px", tabular: true, render: cell("exit") }]),
    { key: "date", header: DATE_HEADER[orderBy], width: "124px", tabular: true, render: cell("date") },
    amount,
  ];
}

function cellText(row: BillingItem, key: string, list: BillingReport): string {
  switch (key) {
    case "plate": return row.plate ?? "—";
    case "vehicle": return vehicleName(row);
    case "yard": return row.yardName ?? "—";
    case "branch": return row.branchName ?? "—";
    case "description": return row.description ?? "Sem descrição";
    case "fiscal": return row.fiscalNumbers.join(", ") || "—";
    case "entry": return formatInstantDay(row.enteredAt);
    case "exit": return formatInstantDay(row.exitedAt);
    case "date": { const [first, ...others] = dates(row); return first ? `${formatDay(first)}${others.length ? ` +${others.length}` : ""}` : "—"; }
    case "count": return integer(row.processCount);
    default: return formatMoney(row.amount, list.currency);
  }
}

/** Quem recebeu em mais de um dia mostra o primeiro e quantos outros; todos estão no detalhe. */
function dates(row: BillingItem): readonly string[] { return [...new Set(row.lines.flatMap((line) => line.date ?? []))].sort(); }

const DETAIL_LINES = 50;

type BillingDetailProps = Pick<BillingReportContentProps, "filters" | "permissions" | "compact" | "onFilters"> & { readonly row: BillingItem; readonly list: BillingReport; readonly onService?: (serviceId: string) => void };

export function BillingDetail({ row, list, filters, permissions, compact, onFilters, onService }: BillingDetailProps) {
  const byVehicle = filters.groupBy === "vehicle";
  const shown = row.lines.slice(0, DETAIL_LINES);
  const canOpenProcess = byVehicle && !row.historical && row.processId !== "" && permissions.includes("impound:read");
  const only = filters.groupBy === "yard" && row.yardId ? { label: "Ver os veículos deste pátio", patch: { groupBy: "vehicle" as const, yardId: row.yardId } }
    : filters.groupBy === "branch" && row.branchId ? { label: "Ver os veículos desta filial", patch: { groupBy: "vehicle" as const, branchId: row.branchId } } : null;
  const service = filters.groupBy === "item" && onService ? row.serviceCatalogId : null;
  return (
    <div className="pat-ab-detail-content" data-billing-detail-expanded="">
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        {byVehicle ? (
          <>
            <div className="pat-ab-detail-col">
              <DetailProp label="Placa">{row.plate ?? "—"}</DetailProp>
              <DetailProp label="Veículo">{vehicleName(row)}</DetailProp>
              <DetailProp label="Origem">{row.historical ? "Sistema antigo" : "Processo de custódia"}</DetailProp>
            </div>
            <div className="pat-ab-detail-col">
              <DetailProp label="Pátio">{row.yardName ?? "—"}</DetailProp>
              <DetailProp label="Filial">{row.branchName ?? "—"}</DetailProp>
              <DetailProp label="Entrada e saída">{formatInstantDay(row.enteredAt)} a {formatInstantDay(row.exitedAt)}</DetailProp>
            </div>
            <div className="pat-ab-detail-col">
              <DetailProp label="Nota fiscal">{row.fiscalNumbers.join(", ") || "—"}</DetailProp>
              <DetailProp label="Ajuste ou estorno">{row.historical ? "—" : row.adjusted ? "Sim" : "Não"}</DetailProp>
              <DetailProp label="Valor no período"><b>{formatMoney(row.amount, list.currency)}</b></DetailProp>
            </div>
          </>
        ) : (
          <>
            <div className="pat-ab-detail-col"><DetailProp label={filters.groupBy === "item" ? "Item cobrado" : filters.groupBy === "yard" ? "Pátio" : "Filial"}>{cellText(row, filters.groupBy === "item" ? "description" : filters.groupBy, list)}</DetailProp></div>
            <div className="pat-ab-detail-col"><DetailProp label="Veículos">{integer(row.processCount)}</DetailProp></div>
            <div className="pat-ab-detail-col"><DetailProp label="Valor no período"><b>{formatMoney(row.amount, list.currency)}</b></DetailProp></div>
          </>
        )}
      </div>
      <div style={{ overflowX: "auto", marginTop: 12 }}>
        <table className="ui-table" aria-label="Itens que formam o valor">
          <thead><tr><th scope="col">Data</th>{byVehicle ? null : <th scope="col">Placa</th>}<th scope="col">Movimento</th><th scope="col">Item</th>{compact ? null : <><th scope="col" style={{ textAlign: "right" }}>Quantidade</th><th scope="col" style={{ textAlign: "right" }}>Unitário</th></>}<th scope="col" style={{ textAlign: "right" }}>Valor</th></tr></thead>
          <tbody>
            {shown.map((line, index) => (
              <tr key={index}>
                <td>{line.date ? formatDay(line.date) : "—"}</td>
                {byVehicle ? null : <td className="pat-mono">{line.plate ?? "—"}</td>}
                <td>{movementLabel(line)}</td>
                <td>{line.description ?? "Sem descrição"}{compact && line.quantity !== null ? ` · ${decimal(line.quantity)} × ${formatMoney(line.unitAmount, list.currency)}` : ""}</td>
                {compact ? null : <><td style={{ textAlign: "right" }}>{line.quantity === null ? "—" : decimal(line.quantity)}</td><td style={{ textAlign: "right" }}>{formatMoney(line.unitAmount, list.currency)}</td></>}
                <td style={{ textAlign: "right" }}><b>{formatMoney(line.amount, list.currency)}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {row.lines.length > shown.length ? <p className="pat-ab-detail-note" style={{ margin: "8px 0 0", fontSize: 12, color: "var(--text-secondary)" }}>Mostrando {integer(shown.length)} de {integer(row.lines.length)} lançamentos. O valor no período conta todos.</p> : null}
      {canOpenProcess || only || service ? (
        <div className="pat-ab-detail-actions">
          {canOpenProcess ? <Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(row.processId)}`}>Abrir o processo</Link> : null}
          {service ? <button type="button" className="pat-btn" onClick={() => onService?.(service)}>Ver os veículos deste serviço</button> : null}
          {only ? <button type="button" className="pat-btn" onClick={() => onFilters(only.patch)}>{only.label}</button> : null}
        </div>
      ) : null}
    </div>
  );
}

function movementLabel(line: BillingLine): string {
  if (line.eventKind === "receipt") return "Recebimento";
  if (line.eventKind === "reversal") return "Estorno";
  if (!line.historical) return "Cobrança";
  return line.selected === false ? "Sistema antigo, não selecionado" : "Sistema antigo";
}

export function periodOf(filters: BillingFilters, today: string): ReportPeriod {
  // "Este mês" vem antes de "Últimos 30 dias" no empate do dia 30: é o padrão desta tela.
  const presets = [...PERIOD_PRESETS].sort((left, right) => Number(right.key === "month") - Number(left.key === "month"));
  const preset = presets.find(({ key }) => { const range = periodRange(key, today); return range.from === filters.from && range.to === filters.to; })?.key ?? "custom";
  return { preset, from: filters.from, to: filters.to, dateType: filters.orderBy };
}

/** Sem moeda informada, o número sai sem símbolo: moeda desconhecida nunca vira real. */
export function formatMoney(value: string | null | undefined, currency: string | null | undefined): string {
  return currency || value == null ? formatCurrency(value, currency ?? undefined) : Number(value).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function vehicleName(row: BillingItem): string { return [row.brand, row.model].filter(Boolean).join(" ") || "—"; }
export function nameOf(options: readonly { readonly id: string; readonly name: string }[], id: string): string { return options.find((option) => option.id === id)?.name ?? "selecionado"; }
export function vehicles(value: number): string { return `${integer(value)} ${value === 1 ? "veículo" : "veículos"}`; }
function records(value: number): string { return `${integer(value)} ${value === 1 ? "registro" : "registros"}`; }
export function yardsLabel(value: number): string { return `${integer(value)} ${value === 1 ? "pátio" : "pátios"}`; }
export function integer(value: number): string { return value.toLocaleString("pt-BR"); }
function decimal(value: string): string { const parsed = Number(value); return Number.isFinite(parsed) ? parsed.toLocaleString("pt-BR", { maximumFractionDigits: 4 }) : value; }
function monthName(competence: string, form: "short" | "long"): string {
  const date = new Date(`${competence}-01T00:00:00Z`);
  const month = new Intl.DateTimeFormat("pt-BR", { month: form, timeZone: "UTC" }).format(date).replace(".", "");
  return form === "long" ? `${month} de ${competence.slice(0, 4)}` : `${month}/${competence.slice(2, 4)}`;
}
/** O instante no dia civil da operação, não no do aparelho de quem abre. */
export function formatInstantDay(value: string | null): string {
  if (!value) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDay(value);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(date);
}
