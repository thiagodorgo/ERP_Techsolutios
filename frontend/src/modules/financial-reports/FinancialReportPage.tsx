import { ArrowDownCircle, ArrowUpCircle, CircleCheck, CircleDollarSign, FileText, type LucideIcon } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../components/dense-list";
import { ColumnBars } from "../../components/charts/DayBars";
import { DetailProp, formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../components/patterns";
import { Skeleton } from "../../components/ui";
import { useAutoRefresh } from "../../hooks/useAutoRefresh";
import { canAccessMoneyReports } from "../../layouts/appSidebarNav";
import { usePermissions } from "../../providers/PermissionProvider";
import { FleetConsumptionPanel } from "../fleet/fuel/components/FleetConsumptionPanel";
import { formatDay } from "../process-reports/components/ProcessReportPrint";
import { ActionAlerts, ActiveFilterChips, ExportButton, FiltersButton, PrintButton, ProcessReportStyles, unavailableReason } from "../process-reports/pages/ProcessMovementsPage";
import { canExportProcessReport } from "../process-reports/process-reports.service";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { useOnline } from "../report-common/useOnline";
import { useReportPaletteSource } from "../report-common/useReportPaletteSource";
import { useReportSessionKey } from "../report-common/useReportSessionKey";
import { formatFinancialReportTotal, formatReportMoney as formatMoney } from "./financial-report.print";
import { FinancialReportPrintPortal } from "./components/FinancialReportPrint";
import { FinancialSheetDialog } from "./components/FinancialSheetDialog";
import { CustomerFilter, SupplierFilter, useRegisteredPartyName } from "./components/PartyFilter";
import { FilterSelect, useNarrowScreen } from "../stock-custody/pages/StockCustodyPage";
import {
  FINANCIAL_REPORT_CURRENCY, financialFiltersFromSearch, financialReportTotal, isPaidView, searchFromFinancialFilters, VIEWS,
  type FinancialFilters, type FinancialReport, type FinancialRow, type FinancialView, type IdFilterKey, type OpenDateBasis,
} from "./financial-reports.service";
import { NO_OPTIONS, filtersForView, useFinancialReport, type FinancialOptions, type FinancialStatus, type ViewSummary } from "./useFinancialReport";

export const FINANCIAL_REPORT_ROUTE = "/relatorios/financeiro";

type FilterPatch = Partial<Omit<FinancialFilters, "limit" | "offset">>;

export function FinancialReportPage() {
  const { permissions } = usePermissions();
  const sessionKey = useReportSessionKey();
  if (!canAccessMoneyReports(permissions)) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar as contas." />;
  return <FinancialReportScreen key={sessionKey} />;
}

function FinancialReportScreen() {
  const { permissions } = usePermissions();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => financialFiltersFromSearch(params), [params]);
  const online = useOnline();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const compact = useNarrowScreen();
  const model = useFinancialReport(filters, online);
  useAutoRefresh(model.refresh, { enabled: online && model.status !== "forbidden" });
  const go = useCallback((next: FinancialFilters) => {
    setExpandedKey(null);
    setParams(searchFromFinancialFilters(next), { replace: true });
  }, [setParams]);
  const { searchTitles } = model;
  const searchFromSidebar = useCallback(async (term: string) => {
    const search = term.slice(0, 120);
    const items = await searchTitles(search);
    return items.map((row) => ({
      id: row.id,
      label: [row.document ?? "Título sem documento", row.partyName].filter(Boolean).join(" · "),
      open: () => {
        go({ ...filters, search, offset: 0 });
        setExpandedKey(row.id);
      },
    }));
  }, [filters, go, searchTitles]);
  useReportPaletteSource(online && model.status !== "forbidden" ? searchFromSidebar : null);
  const { clearPrint } = model;
  // O nome do cliente/fornecedor vem da escolha; aberto pelo endereço, do título listado; sem título, do cadastro.
  const [chosen, setChosen] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const knownName = chosen && chosen.id === filters.partyId ? chosen.name : model.list?.items[0]?.partyName ?? undefined;
  const receivable = filters.view.startsWith("receivable");
  const lookup = !knownName && model.status !== "loading" && permissions.includes(receivable ? "customers:read" : "suppliers:read");
  const registeredName = useRegisteredPartyName(receivable ? "customer" : "supplier", lookup ? filters.partyId : undefined);
  const partyName = knownName ?? registeredName;
  const onPrinted = useCallback(() => clearPrint(), [clearPrint]);
  return (
    <>
    <FinancialReportContent
      {...model} permissions={permissions} filters={filters} online={online} filtersOpen={filtersOpen} expandedKey={expandedKey} compact={compact}
      onFilters={(change) => go({ ...filtersForView(filters, change.view ?? filters.view), ...change, offset: 0 })} onPage={(offset) => go({ ...filters, offset })}
      onToggleFilters={() => setFiltersOpen((open) => !open)} onExpand={(key) => setExpandedKey((current) => (current === key ? null : key))}
      onRetry={() => void model.refresh()} onExport={(format) => void model.runExport(format)} onPrint={() => void model.runPrint("print", partyName)} onView={() => void model.runPrint("view", partyName)}
      partyName={partyName} onPartyName={(id, name) => setChosen({ id, name })}
    />
    <FleetConsumptionPanel from={filters.from} to={filters.to} onYard={(id) => go({ ...filters, yardId: id === filters.yardId ? undefined : id, offset: 0 })} />
    {model.print ? (model.printMode === "view"
      ? <FinancialSheetDialog {...model.print} onPrint={model.printShown} onClose={onPrinted} />
      : <FinancialReportPrintPortal {...model.print} onDone={onPrinted} />) : null}
    </>
  );
}

export type FinancialReportContentProps = {
  readonly status: FinancialStatus;
  readonly list: FinancialReport | null;
  /** Contagem do servidor e valor do recorte ou da página de cada visão. */
  readonly summaries: Partial<Record<FinancialView, ViewSummary>> | null;
  readonly stale: boolean;
  readonly online: boolean;
  readonly updatedAt: string | null;
  readonly errorDetail: string | null;
  readonly permissions: readonly string[];
  readonly filters: FinancialFilters;
  readonly options?: FinancialOptions;
  readonly filtersOpen: boolean;
  readonly expandedKey: string | null;
  readonly exportState: ReportActionState;
  readonly printState?: ReportActionState;
  readonly onPrint?: () => void;
  readonly onView?: () => void;
  readonly partyName?: string;
  readonly onPartyName?: (id: string, name: string) => void;
  readonly documentTypesFailed?: boolean;
  readonly retryDocumentTypes?: () => void;
  readonly compact?: boolean;
  readonly onFilters: (change: FilterPatch) => void;
  readonly onPage: (offset: number) => void;
  readonly onToggleFilters: () => void;
  readonly onExpand: (key: string) => void;
  readonly onRetry: () => void;
  readonly onExport: (format: "csv" | "xlsx") => void;
};

export function FinancialReportContent(props: FinancialReportContentProps) {
  const { status, list, filters } = props;
  const forbidden = status === "forbidden";
  const actions = (
    <div className="process-report-actions relacao-financeira-acoes">
      <FiltersButton open={props.filtersOpen} onToggle={props.onToggleFilters} />
      {canExportProcessReport(props.permissions) && props.online ? <>
        <ExportButton total={list?.total ?? 0} status={status} state={props.exportState} onExport={props.onExport} />
        <ViewSheetButton total={list?.total ?? 0} status={status} busy={props.printState?.busy ?? false} onView={() => props.onView?.()} />
        <PrintButton total={list?.total ?? 0} status={status} state={props.printState ?? { busy: false, error: null }} onPrint={() => props.onPrint?.()} />
      </> : null}
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="financial-report" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Contas a receber e a pagar" actions={forbidden ? undefined : actions} />
      {forbidden ? (
        <StatePanel
          tone="forbidden" title="Acesso não permitido" detail={props.errorDetail ?? "Seu perfil não pode consultar as contas."}
          actions={props.errorDetail ? <StatePanelAction label="Limpar filtros" onClick={() => props.onFilters(CLEAR_FILTERS)} /> : undefined}
        />
      ) : (
        <>
          {!props.online ? <div role="status" className="pat-banner pat-banner--warning" data-sem-conexao=""><span>Sem conexão com a internet. Os valores voltam a atualizar quando ela retornar.</span></div> : null}
          {props.filtersOpen ? <FinancialFilterCard {...props} /> : null}
          <ActionAlerts exportState={props.exportState} printState={props.printState} />
          {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={props.onRetry} /> : <UpdatedLine at={list ? props.updatedAt : null} />}
          <ViewBlocks {...props} />
          {list && list.pendingReviewCount > 0 ? (
            <div role="status" className="pat-banner pat-banner--warning" data-pendencias="">
              <span><b>{records(list.pendingReviewCount)}</b> do acervo em revisão {list.pendingReviewCount === 1 ? "fica" : "ficam"} fora desta lista e dos totais até a conferência.</span>
            </div>
          ) : null}
          <ActiveFilterChips chips={activeChips(props)} />
          <ViewCounts {...props} />
          <FinancialList {...props} />
        </>
      )}
    </section>
  );
}

/** Mesmas condições do Imprimir: a folha na tela é a que iria para o papel. */
function ViewSheetButton({ total, status, busy, onView }: { readonly total: number; readonly status: FinancialStatus; readonly busy: boolean; readonly onView: () => void }) {
  const reason = unavailableReason(status, total, "imprimir");
  return <button type="button" className="pat-btn" disabled={reason !== null || busy} title={reason ?? "Ler na tela a folha que será impressa"} onClick={onView}><FileText size={15} aria-hidden="true" /> Ver folha</button>;
}

function UpdatedLine({ at }: { readonly at: string | null }) {
  const time = formatClockTime(at);
  if (!time) return null;
  return (
    <p style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>
      <span>Atualizado às {time}</span>
    </p>
  );
}

const BLOCK_ICONS: Readonly<Record<FinancialView, LucideIcon>> = {
  receivable_open: ArrowDownCircle, receivable_paid: CircleCheck, payable_open: ArrowUpCircle, payable_paid: CircleDollarSign,
};

function ViewBlocks({ filters, summaries, onFilters }: FinancialReportContentProps) {
  const lines = Math.max(1, ...VIEWS.map(({ id }) => summaries?.[id]?.amounts.length ?? 0));
  return (
    <div className="pat-kpi-row pat-kpi-row--4 relacao-financeira-indicadores">
      {VIEWS.map((view) => {
        const summary = summaries?.[view.id];
        const on = filters.view === view.id;
        const amounts = summary?.amounts ?? ["—"];
        const count = summary ? `${integer(summary.total)} ${summary.total === 1 ? "título" : "títulos"}` : undefined;
        const hint = summary?.pageOnly ? `${count} · Valor só da página` : count;
        return (
          <KpiStatCard
            key={view.id} icon={BLOCK_ICONS[view.id]} iconColor="var(--color-core-primary)" iconBg="var(--surface-subtle)"
            value={
              <span className="relacao-financeira-indicadores__valores" style={{ minHeight: `${lines}lh` }}>
                {amounts.map((amount) => <span key={amount}>{amount}</span>)}
              </span>
            } label={view.short} hint={hint}
            ariaLabel={summary ? `${view.label}, ${amounts.join(" e ")}, ${hint}: ver a lista` : `${view.label}: ver a lista`} pressed={on} border={on ? "var(--color-status-info)" : undefined}
            onClick={() => onFilters({ view: view.id })}
          />
        );
      })}
    </div>
  );
}

function ViewCounts({ filters, summaries, onFilters }: FinancialReportContentProps) {
  if (!summaries) return null;
  return (
    <section className="pat-an-card" aria-label="Títulos por situação">
      <div className="pat-an-card__title"><span>Títulos por situação</span></div>
      <ColumnBars
        ariaLabel="Quantidade de títulos por situação"
        pressedKey={filters.view}
        onSelect={(key) => {
          const view = VIEWS.find((item) => item.id === key);
          if (view) onFilters({ view: view.id });
        }}
        items={VIEWS.map((view) => {
          const count = summaries[view.id]?.total ?? null;
          const label = count === null ? "quantidade indisponível" : `${integer(count)} ${count === 1 ? "título" : "títulos"}`;
          return {
            key: view.id,
            label: view.short,
            ariaLabel: `${view.label}, ${label}: ver a lista`,
            value: count,
            bars: [{ tone: view.id.startsWith("receivable") ? "inflow" : "outflow", value: count }],
          };
        })}
      />
    </section>
  );
}

const ID_FILTERS: readonly { readonly key: IdFilterKey; readonly id: string; readonly label: string; readonly all: string; readonly options: keyof FinancialOptions }[] = [
  { key: "branchId", id: "con-filial", label: "Filial", all: "Todas as filiais", options: "branches" },
  { key: "yardId", id: "con-patio", label: "Pátio", all: "Todos os seus pátios", options: "yards" },
  { key: "uopId", id: "con-uop", label: "Unidade operacional", all: "Todas as unidades", options: "uops" },
  { key: "authorityId", id: "con-delegacia", label: "Delegacia", all: "Todas as delegacias", options: "authorities" },
  { key: "accountId", id: "con-conta", label: "Conta ou caixa", all: "Todas as contas", options: "accounts" },
  { key: "documentTypeId", id: "con-tipo", label: "Tipo de documento", all: "Todos os tipos", options: "documentTypes" },
  { key: "historyCategoryId", id: "con-historico", label: "Histórico", all: "Todos os históricos", options: "histories" },
  { key: "costCenterId", id: "con-centro", label: "Centro de custo", all: "Todos os centros", options: "costCenters" },
  { key: "originCategoryId", id: "con-origem", label: "Origem", all: "Todas as origens", options: "origins" },
];

const partyLabel = (view: FinancialView) => (view.startsWith("receivable") ? "Cliente" : "Fornecedor");
const CLEAR_FILTERS: FilterPatch = {
  from: undefined,
  to: undefined,
  search: undefined,
  basis: "due",
  partyId: undefined,
  ...Object.fromEntries(ID_FILTERS.map((filter) => [filter.key, undefined])),
};

function FinancialFilterCard({ filters, options = NO_OPTIONS, permissions, partyName, onPartyName, documentTypesFailed, retryDocumentTypes, onFilters }: FinancialReportContentProps) {
  const receivable = filters.view.startsWith("receivable");
  const PartyFilter = receivable ? CustomerFilter : SupplierFilter;
  const [from, setFrom] = useState(filters.from ?? "");
  const [to, setTo] = useState(filters.to ?? "");
  useEffect(() => { setFrom(filters.from ?? ""); setTo(filters.to ?? ""); }, [filters.from, filters.to]);
  const paid = isPaidView(filters.view);
  const apply = (nextFrom: string, nextTo: string) => {
    setFrom(nextFrom);
    setTo(nextTo);
    if (nextFrom && nextTo && nextFrom <= nextTo) onFilters({ from: nextFrom, to: nextTo });
    else if (!nextFrom && !nextTo) onFilters({ from: undefined, to: undefined });
  };
  return (
    <div className="pat-filter-card" role="group" aria-label="Filtros das contas">
      <div className="pat-filter-grid">
        <div className="pat-filter-field">
          <label htmlFor="con-data">Data considerada</label>
          <select id="con-data" disabled={paid} value={paid ? "payment" : filters.basis} onChange={(event) => onFilters({ basis: event.target.value as OpenDateBasis })}>
            {paid ? <option value="payment">Data do pagamento</option> : <><option value="due">Data de vencimento</option><option value="issue">Data de emissão</option></>}
          </select>
        </div>
        <div className="pat-filter-field"><label htmlFor="con-de">De</label><input id="con-de" type="date" value={from} onChange={(event) => apply(event.target.value, to)} /></div>
        <div className="pat-filter-field"><label htmlFor="con-ate">Até</label><input id="con-ate" type="date" value={to} min={from || undefined} onChange={(event) => apply(from, event.target.value)} /></div>
        {permissions.includes(receivable ? "customers:read" : "suppliers:read") ? (
          <PartyFilter key={receivable ? "cliente" : "fornecedor"} value={filters.partyId} valueName={partyName ?? "selecionado"} onChange={(partyId, name) => { if (partyId && name) onPartyName?.(partyId, name); onFilters({ partyId }); }} />
        ) : null}
        {ID_FILTERS.map((filter) => {
          const list = options[filter.options];
          return list.length > 0 ? <FilterSelect key={filter.key} id={filter.id} label={filter.label} all={filter.all} value={filters[filter.key]} options={list} onChange={(value) => onFilters({ [filter.key]: value })} /> : null;
        })}
        <button type="button" className="pat-btn" style={{ justifySelf: "start", alignSelf: "end" }} onClick={() => {
          setFrom(""); setTo("");
          onFilters(CLEAR_FILTERS);
        }}>Limpar filtros</button>
      </div>
      {documentTypesFailed ? (
        <div role="alert" className="pat-banner pat-banner--error" style={{ marginTop: "var(--space-12)" }}><span>Não foi possível carregar os tipos de documento.</span> <button type="button" className="pat-link" onClick={retryDocumentTypes}>Tentar de novo</button></div>
      ) : null}
    </div>
  );
}

function activeChips({ filters, options = NO_OPTIONS, partyName, onFilters }: FinancialReportContentProps) {
  const chip = (key: string, label: string | null, clear: FilterPatch) => (label === null ? [] : [{ key, label, clear: () => onFilters(clear) }]);
  return [
    ...chip("periodo", filters.from && filters.to ? `${formatDay(filters.from)} a ${formatDay(filters.to)}` : null, { from: undefined, to: undefined }),
    ...chip("busca", filters.search ? `Busca: ${filters.search}` : null, { search: undefined }),
    ...chip("pessoa", filters.partyId ? `${partyLabel(filters.view)}: ${partyName ?? "selecionado"}` : null, { partyId: undefined }),
    ...ID_FILTERS.flatMap((filter) => chip(filter.key, filters[filter.key] ? `${filter.label}: ${options[filter.options].find((item) => item.id === filters[filter.key])?.name ?? "selecionado"}` : null, { [filter.key]: undefined })),
  ];
}

function FinancialList(props: FinancialReportContentProps) {
  const { list, status, filters } = props;
  const view = VIEWS.find((item) => item.id === filters.view)!;
  const hasTotal = list !== null && (Boolean(list.totalsByCurrency?.length) || financialReportTotal(list, view.id) !== null);
  return (
    <section className="ui-card" aria-label={view.label}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <div className="pat-os-tabs" role="tablist" aria-label="Visão das contas">
          {VIEWS.map((tab) => (
            <button key={tab.id} type="button" role="tab" aria-selected={filters.view === tab.id} className={filters.view === tab.id ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => props.onFilters({ view: tab.id })}>{tab.label}</button>
          ))}
        </div>
        {list ? <span className="pat-os-count" data-totais=""><b>{integer(list.total)}</b> {list.total === 1 ? "título" : "títulos"}
          {hasTotal ? <> · {view.paid ? "valor pago" : "valor"} <b>{formatFinancialReportTotal(list, view.paid, formatMoney, FINANCIAL_REPORT_CURRENCY)}</b></> : null}
        </span> : null}
      </div>
      {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={8} /></div> : null}
      {status === "error" ? <StatePanel embedded tone="error" title={props.online ? "Não foi possível carregar as contas" : "Sem conexão"} detail={props.errorDetail ?? (props.online ? "Tente novamente para consultar os dados do servidor." : "Conecte-se à internet para consultar as contas.")} actions={props.online ? <StatePanelAction label="Tentar novamente" onClick={props.onRetry} /> : undefined} /> : null}
      {status === "empty" ? <StatePanel
        embedded tone="empty" title={filters.offset > 0 ? "Nenhum título nesta página" : "Nenhum título com estes filtros"}
        detail="Mude o período ou os filtros para consultar outros títulos."
        actions={filters.offset > 0 ? <StatePanelAction label="Voltar à primeira página" onClick={() => props.onPage(0)} /> : undefined}
      /> : null}
      {status === "ready" && list ? (
        <>
          <DenseTable
            rows={list.items} keyForRow={(row) => row.id} sort={null} onSort={() => undefined} expandedKey={props.expandedKey} onRowClick={(row) => props.onExpand(row.id)}
            columns={financialColumns(filters.view).filter((column) => !props.compact || COMPACT_KEYS.has(column.key)).map((column) => props.compact ? { ...column, width: COMPACT_WIDTHS[column.key] } : column)}
            cellTitle={(row, key) => cellText(row, key, filters.view)}
            renderDetail={(row) => <FinancialDetail row={row} view={filters.view} />}
          />
          <TablePager pageSize={list.limit} pageSizeOptions={[list.limit]} onPageSize={() => undefined} rangeLabel={`${integer(list.offset + 1)}–${integer(list.offset + list.items.length)} de ${integer(list.total)}`} canPrev={list.offset > 0} canNext={list.offset + list.items.length < list.total} onPrev={() => props.onPage(Math.max(0, list.offset - list.limit))} onNext={() => props.onPage(list.offset + list.limit)} />
        </>
      ) : null}
    </section>
  );
}

const COMPACT_KEYS: ReadonlySet<string> = new Set(["document", "date", "party", "amount"]);
const COMPACT_WIDTHS: Readonly<Record<string, string>> = { document: "22%", date: "24%", party: "29%", amount: "25%" };

/** Colunas na ordem dos relatórios antigos. */
function financialColumns(view: FinancialView): DenseColumn<FinancialRow>[] {
  const receivable = view.startsWith("receivable");
  const paid = isPaidView(view);
  const text = (key: string) => (row: FinancialRow) => cellText(row, key, view);
  return [
    { key: "document", header: "Documento", width: "110px", render: text("document") },
    { key: "installment", header: "Parcela", width: "70px", render: text("installment") },
    { key: "date", header: paid ? "Pagamento" : "Vencimento", width: "104px", tabular: true, render: text("date") },
    { key: "party", header: receivable ? "Cliente/Parceiro" : "Fornecedor", render: text("party") },
    ...(receivable ? [] : [{ key: "description", header: paid ? "Descrição" : "Descrição da despesa", render: text("description") }]),
    { key: "amount", header: paid ? "Valor pago" : "Valor", width: "124px", align: "right", tabular: true, render: (row) => <b>{cellText(row, "amount", view)}</b> },
    { key: "documentType", header: "Tipo", width: "12%", render: text("documentType") },
    { key: "history", header: "Histórico", width: "14%", render: text("history") },
  ];
}

function cellText(row: FinancialRow, key: string, view: FinancialView): string {
  const paid = isPaidView(view);
  switch (key) {
    case "document": return row.document ?? "—";
    case "installment": return row.installment || "—";
    case "date": { const day = paid ? row.paymentDate : row.dueDate; return day ? formatDay(day.slice(0, 10)) : "—"; }
    case "party": return row.partyName ?? "—";
    case "description": return row.description ?? "—";
    case "documentType": return row.documentType ?? "—";
    case "history": return row.history ?? "—";
    default: return formatMoney(paid ? row.paidAmount : row.amount, row.currency);
  }
}

function FinancialDetail({ row, view }: { readonly row: FinancialRow; readonly view: FinancialView }) {
  const receivable = view.startsWith("receivable");
  const day = (value: string | null) => (value ? formatDay(value.slice(0, 10)) : "—");
  return (
    <div className="pat-ab-detail-content" data-financial-detail-expanded="">
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <div className="pat-ab-detail-col">
          <DetailProp label={receivable ? "Cliente/Parceiro" : "Fornecedor"}>{row.partyName ?? "—"}</DetailProp>
          <DetailProp label="Documento">{[row.document, row.installment ? `parcela ${row.installment}` : null].filter(Boolean).join(" · ") || "—"}</DetailProp>
          <DetailProp label="Tipo de documento">{row.documentType ?? "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Emissão">{day(row.issueDate)}</DetailProp>
          <DetailProp label="Vencimento">{day(row.dueDate)}</DetailProp>
          <DetailProp label="Pagamento">{day(row.paymentDate)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor"><b>{formatMoney(row.amount, row.currency)}</b></DetailProp>
          <DetailProp label="Valor pago">{row.paidAmount === null ? "—" : formatMoney(row.paidAmount, row.currency)}</DetailProp>
          <DetailProp label="Conta ou caixa">{row.account ?? "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Histórico">{row.history ?? "—"}</DetailProp>
          <DetailProp label="Centro de custo">{row.costCenter ?? "—"}</DetailProp>
          <DetailProp label="Origem">{row.origin ?? "—"}</DetailProp>
        </div>
      </div>
      <DetailProp label="Descrição">{row.description ?? row.category ?? "—"}</DetailProp>
    </div>
  );
}

function integer(value: number): string { return value.toLocaleString("pt-BR"); }
function records(value: number): string { return `${integer(value)} ${value === 1 ? "título" : "títulos"}`; }
