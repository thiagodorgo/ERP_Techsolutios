import { Banknote, HandCoins, Lock, RefreshCw, Send } from "lucide-react";
import React, { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../components/charts/ProportionBars";
import { usePaletteSource } from "../../components/command-palette/sources";
import { DenseTable, type DenseColumn } from "../../components/dense-list";
import { DetailProp, formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../components/patterns";
import { Chip, Skeleton } from "../../components/ui";
import { canAccessMoneyReports } from "../../layouts/appSidebarNav";
import { usePermissions } from "../../providers/PermissionProvider";
import { formatMoney, integer, nameOf } from "../billing-report/BillingReportPage";
import { businessToday } from "../billing-report/billing-report.service";
import { formatDay } from "../process-reports/components/ProcessReportPrint";
import { ActionAlerts, ActiveFilterChips, ExportButton, FiltersButton, PERIOD_PRESETS, PeriodSelect, ProcessReportStyles } from "../process-reports/pages/ProcessMovementsPage";
import { canExportProcessReport, periodRange } from "../process-reports/process-reports.service";
import type { ReportPeriod } from "../process-reports/process-reports.types";
import { useReportSessionKey } from "../report-common/useReportSessionKey";
import { FilterSelect, useNarrowScreen } from "../stock-custody/pages/StockCustodyPage";
import { HOLD_LABEL, methodLabel, PART_LABEL, recipientLabel, STATUS_COLOR, STATUS_LABEL, STATUS_SHORT, STATUS_TONE } from "./payment-receipts.labels";
import { defaultPeriod, fetchReceipts, filtersFromSearch, normalizeReceiptPlate, isFilterableMethod, MAX_PERIOD_DAYS, periodFits, searchFromFilters } from "./payment-receipts.service";
import { RECEIPT_METHODS, RECEIPT_STATUSES, type ReceiptFilters, type ReceiptItem, type ReceiptMethod, type ReceiptReport, type ReceiptStatus } from "./payment-receipts.types";
import { usePaymentReceipts } from "./usePaymentReceipts";

type FilterPatch = Partial<Omit<ReceiptFilters, "limit" | "offset">>;

/** B-LEG-M13-05c — de cada cobrança paga, quanto coube a cada destinatário e o que já foi confirmado. Todo número vem do servidor. */
export function PaymentReceiptsPage() {
  const { permissions } = usePermissions();
  const sessionKey = useReportSessionKey();
  if (!canAccessMoneyReports(permissions)) return <Forbidden />;
  return <PaymentReceiptsScreen key={sessionKey} permissions={permissions} />;
}

function Forbidden() {
  return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os recebimentos." />;
}

type ViewProps = ReturnType<typeof usePaymentReceipts> & {
  readonly filters: ReceiptFilters;
  readonly today: string;
  readonly expandedId: string | null;
  readonly onFilters: (change: FilterPatch) => void;
  readonly onPage: (offset: number) => void;
  readonly onExpand: (id: string) => void;
};

function PaymentReceiptsScreen({ permissions }: { readonly permissions: readonly string[] }) {
  const [params, setParams] = useSearchParams();
  const today = businessToday();
  const filters = useMemo(() => filtersFromSearch(params, today), [params, today]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const model = usePaymentReceipts(filters);
  const go = useCallback((next: ReceiptFilters) => { setExpandedId(null); setParams(searchFromFilters(next, today), { replace: true }); }, [setParams, today]);
  const searchPlate = useCallback(async (query: string) => {
    const search = normalizeReceiptPlate(query);
    if (search.length < 2) return [];
    const next = { ...filters, search, offset: 0 };
    const report = await fetchReceipts(next, model.context);
    if (report.total === 0) return [];
    return [{ id: `recebimentos-placa-${search}`, label: `Recebimentos · ${search} · ${plural(report.total, "parte", "partes")} · ${formatMoney(report.totals.amount, report.currency)}`, open: () => go(next) }];
  }, [filters, model.context, go]);
  usePaletteSource(model.status === "forbidden" ? null : searchPlate);
  const view: ViewProps = {
    ...model, filters, today, expandedId,
    onFilters: (change) => go({ ...filters, ...change, offset: 0 }),
    onPage: (offset) => go({ ...filters, offset }),
    onExpand: (id) => setExpandedId((current) => (current === id ? null : id)),
  };
  const toggleFilters = () => setFiltersOpen((open) => !open);
  const forbidden = model.status === "forbidden";
  const actions = (
    <div className="process-report-actions">
      <PeriodSelect period={periodOf(filters, today)} onPeriod={({ from, to }) => view.onFilters({ from, to })} onCustom={filtersOpen ? undefined : toggleFilters} />
      <FiltersButton open={filtersOpen} onToggle={toggleFilters} />
      {canExportProcessReport(permissions) ? <ExportButton total={model.list?.total ?? 0} status={model.status} state={model.exportState} onExport={(format) => void model.runExport(format)} /> : null}
    </div>
  );
  return (
    <section className="page-stack process-reports-page recebimentos-page" data-screen="payment-receipts">
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Recebimentos e distribuição" subtitle="De cada cobrança paga, quanto coube a cada destinatário e o que já foi confirmado." actions={forbidden ? undefined : actions} />
      {forbidden ? <Forbidden /> : (
        <>
          {filtersOpen ? <ReceiptFilterCard {...view} /> : null}
          <ActionAlerts exportState={model.exportState} />
          {model.stale ? <StaleDataBanner lastUpdatedAt={model.updatedAt} onRetry={() => void model.refresh()} /> : <UpdatedLine at={model.updatedAt} filters={filters} onRefresh={() => void model.refresh()} />}
          <Indicators {...view} />
          {model.byStatus && model.byMethod && (model.byStatus.totals.parts > 0 || model.byMethod.totals.parts > 0) ? <Charts {...view} statusReport={model.byStatus} methodReport={model.byMethod} /> : null}
          {model.list && model.list.held.count > 0 ? (
            <div role="status" className="pat-banner pat-banner--warning" data-nao-distribuido="">
              <span><b>{formatMoney(model.list.held.amount, model.list.currency)}</b> em {plural(model.list.held.count, "pagamento recebido", "pagamentos recebidos")} ainda não {model.list.held.count === 1 ? "foi distribuído" : "foram distribuídos"}. Esse valor não entra na lista nem nos totais.</span>
            </div>
          ) : null}
          <ReceiptList {...view} />
        </>
      )}
    </section>
  );
}

function UpdatedLine({ at, filters, onRefresh }: { readonly at: string | null; readonly filters: ReceiptFilters; readonly onRefresh: () => void }) {
  const time = formatClockTime(at);
  if (!time) return null;
  return (
    <p className="recebimentos-atualizado">
      <span>Cobranças emitidas de {formatDay(filters.from)} a {formatDay(filters.to)} · Atualizado às {time}</span>
      <button type="button" className="pat-link" onClick={onRefresh}><RefreshCw size={12} aria-hidden="true" /> Atualizar</button>
    </p>
  );
}

function Indicators({ filters, byStatus, onFilters }: ViewProps) {
  const totals = byStatus?.totals;
  const currency = byStatus?.currency;
  // Recorte sem parte nenhuma não tem moeda: "0,00" solto pareceria valor sem unidade.
  const money = (value: string | null | undefined) => (totals?.parts === 0 ? "—" : formatMoney(value, currency));
  const primary = "var(--color-core-primary)";
  const surface = "var(--surface-panel-muted)";
  // Situação que não aparece no recorte não tem parte nenhuma: zero de verdade, não número que faltou.
  const group = (status: ReceiptStatus) => totals?.byStatus.find((item) => item.key === status) ?? { count: 0, amount: "0.00" };
  const card = (status: ReceiptStatus | undefined) => {
    const pressed = filters.status === status;
    return { pressed, border: pressed ? "var(--color-status-info)" : undefined, onClick: totals ? () => onFilters({ status: pressed ? undefined : status }) : undefined };
  };
  const hint = (status: ReceiptStatus, note: string) => (totals ? `${plural(group(status).count, "parte", "partes")} · ${note}` : undefined);
  return (
    <div className="pat-kpi-row pat-kpi-row--4">
      <KpiStatCard icon={HandCoins} iconColor={primary} iconBg={surface} value={money(totals?.amount)} label="Total das partes" hint={totals ? `${plural(totals.parts, "parte", "partes")} de ${plural(totals.payments, "pagamento", "pagamentos")}` : undefined} ariaLabel="Total das partes: ver todas as situações" {...card(undefined)} />
      <KpiStatCard icon={Banknote} iconColor="var(--color-status-success)" iconBg={surface} value={money(totals?.received)} label="Recebido" hint={hint("RECEIVED", "crédito confirmado")} ariaLabel="Recebido: ver só estas partes" {...card("RECEIVED")} />
      <KpiStatCard icon={Send} iconColor={primary} iconBg={surface} value={money(totals ? group("TO_PAY").amount : null)} label="A repassar" hint={hint("TO_PAY", "a enviar")} ariaLabel="A repassar: ver só estas partes" {...card("TO_PAY")} />
      <KpiStatCard icon={Lock} iconColor="var(--color-status-danger)" iconBg={surface} value={money(totals?.retained)} label="Retido" hint={hint("RETAINED", "devido, não recebido")} ariaLabel="Retido: ver só estas partes" {...card("RETAINED")} />
    </div>
  );
}

function Charts({ filters, statusReport, methodReport, onFilters }: ViewProps & { readonly statusReport: ReceiptReport; readonly methodReport: ReceiptReport }) {
  // O número só dá o tamanho da barra; o valor escrito é o que veio do servidor.
  const bar = (key: string, label: string, color: string, group: { readonly count: number; readonly amount: string }, currency: string | null) => ({
    key, label, color, value: Number(group.amount), displayValue: formatMoney(group.amount, currency),
    ariaLabel: `${label}: ${formatMoney(group.amount, currency)} em ${plural(group.count, "parte", "partes")}. Filtrar a lista`,
  });
  const unknown = methodReport.totals.byMethod.filter((item) => item.key !== null && !isFilterableMethod(item.key));
  return (
    <div className="recebimentos-graficos">
      <article className="pat-an-card">
        <div className="pat-an-card__title"><span>Por situação</span><small>valor das partes · clique para filtrar</small></div>
        <ProportionBars
          ariaLabel="Filtrar por situação" pressedKey={filters.status ?? null} onSelect={(key) => onFilters({ status: key === filters.status ? undefined : (key as ReceiptStatus) })}
          items={statusReport.totals.byStatus.map((item) => bar(item.key, STATUS_LABEL[item.key], STATUS_COLOR[item.key], item, statusReport.currency))}
        />
      </article>
      <article className="pat-an-card">
        <div className="pat-an-card__title"><span>Por forma de pagamento</span><small>valor das partes · clique para filtrar</small></div>
        <ProportionBars
          ariaLabel="Filtrar por forma de pagamento" pressedKey={filters.method ?? null} onSelect={(key) => onFilters({ method: key === filters.method ? undefined : (key as ReceiptMethod) })}
          items={methodReport.totals.byMethod.flatMap((item) => (item.key === null || isFilterableMethod(item.key) ? [bar(item.key ?? "unknown", methodLabel(item.key ?? "unknown"), "var(--color-core-primary)", item, methodReport.currency)] : []))}
        />
        {unknown.map((item) => <p key={item.key ?? "sem-forma"} className="recebimentos-atualizado">Sem forma identificada: {formatMoney(item.amount, methodReport.currency)} em {plural(item.count, "parte", "partes")}.</p>)}
      </article>
    </div>
  );
}

const STATUS_OPTIONS = RECEIPT_STATUSES.map((id) => ({ id, name: STATUS_LABEL[id] }));
const METHOD_OPTIONS = RECEIPT_METHODS.map((id) => ({ id, name: methodLabel(id) }));

function ReceiptFilterCard({ filters, scopes, today, onFilters }: ViewProps) {
  const [refused, setRefused] = useState(false);
  const range = (from: string, to: string) => {
    if (!from || !to) return;
    const fits = periodFits(from, to);
    setRefused(!fits);
    if (fits) onFilters({ from, to });
  };
  const clean = searchFromFilters({ ...filters, offset: 0 }, today).toString() === "";
  return (
    <div className="pat-filter-card" id="rel-filtros" role="group" aria-label="Filtros dos recebimentos">
      <div className="pat-filter-grid">
        <div className="pat-filter-field"><label htmlFor="rec-placa">Placa</label><input id="rec-placa" type="search" value={filters.search ?? ""} maxLength={10} onChange={(event) => onFilters({ search: normalizeReceiptPlate(event.target.value) || undefined })} /></div>
        <div className="pat-filter-field"><label htmlFor="rec-de">Emissão on-line / recebimento no balcão, de</label><input id="rec-de" type="date" value={filters.from} max={filters.to} aria-describedby={refused ? "rec-periodo" : undefined} onChange={(event) => range(event.target.value, filters.to)} /></div>
        <div className="pat-filter-field"><label htmlFor="rec-ate">Até</label><input id="rec-ate" type="date" value={filters.to} min={filters.from} aria-describedby={refused ? "rec-periodo" : undefined} onChange={(event) => range(filters.from, event.target.value)} /></div>
        <FilterSelect id="rec-situacao" label="Situação" all="Todas as situações" value={filters.status} options={STATUS_OPTIONS} onChange={(status) => onFilters({ status: status as ReceiptStatus | undefined })} />
        <FilterSelect id="rec-forma" label="Forma de pagamento" all="Todas as formas" value={filters.method} options={METHOD_OPTIONS} onChange={(method) => onFilters({ method: method as ReceiptMethod | undefined })} />
        {scopes.yards.length > 0 ? <FilterSelect id="rec-patio" label="Pátio" all="Todos os seus pátios" value={filters.yardId} options={scopes.yards} onChange={(yardId) => onFilters({ yardId })} /> : null}
        {scopes.branches.length > 0 ? <FilterSelect id="rec-filial" label="Filial" all="Todas as filiais" value={filters.branchId} options={scopes.branches} onChange={(branchId) => onFilters({ branchId })} /> : null}
        <button type="button" className="pat-btn recebimentos-limpar" disabled={clean} onClick={() => { setRefused(false); onFilters({ ...defaultPeriod(today), status: undefined, method: undefined, yardId: undefined, branchId: undefined, recipientId: undefined, search: undefined }); }}>Limpar filtros</button>
      </div>
      {refused ? <p id="rec-periodo" role="alert" className="recebimentos-atualizado">Escolha um período de até {MAX_PERIOD_DAYS} dias. A lista continua no período anterior.</p> : null}
    </div>
  );
}

function activeChips({ filters, scopes, list, today, onFilters }: ViewProps) {
  const standard = defaultPeriod(today);
  const chip = (key: string, label: string | false | undefined, clear: FilterPatch) => (label ? [{ key, label, clear: () => onFilters(clear) }] : []);
  return [
    ...chip("periodo", (filters.from !== standard.from || filters.to !== standard.to) && `${formatDay(filters.from)} a ${formatDay(filters.to)}`, standard),
    ...chip("placa", filters.search && `Placa: ${filters.search}`, { search: undefined }),
    ...chip("situacao", filters.status && `Situação: ${STATUS_LABEL[filters.status]}`, { status: undefined }),
    ...chip("forma", filters.method && `Forma: ${methodLabel(filters.method)}`, { method: undefined }),
    ...chip("destinatario", filters.recipientId && `Destinatário: ${list?.items.find((row) => row.recipientId === filters.recipientId)?.recipientName ?? "escolhido"}`, { recipientId: undefined }),
    ...chip("patio", filters.yardId && `Pátio: ${nameOf(scopes.yards, filters.yardId)}`, { yardId: undefined }),
    ...chip("filial", filters.branchId && `Filial: ${nameOf(scopes.branches, filters.branchId)}`, { branchId: undefined }),
  ];
}

function ReceiptList(props: ViewProps) {
  const { list, status } = props;
  const compact = useNarrowScreen();
  const currency = list?.currency ?? null;
  return (
    <section className="ui-card" aria-label="Partes de cada pagamento">
      <div className="recebimentos-topo">
        <span className="pat-table__title">Partes de cada pagamento</span>
        {list ? <span className="pat-os-count" data-totais=""><b>{plural(list.total, "parte", "partes")}</b>{list.total > 0 ? <> · total <b>{formatMoney(list.totals.amount, currency)}</b></> : null}</span> : null}
      </div>
      <ActiveFilterChips chips={activeChips(props)} />
      {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={8} /></div> : null}
      {status === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar os recebimentos" detail={props.errorDetail ?? "Tente novamente para consultar os dados do servidor."} actions={<StatePanelAction label="Tentar novamente" onClick={() => void props.refresh()} />} /> : null}
      {status === "empty" && list ? (list.total > 0
        ? <StatePanel embedded tone="empty" title="Esta página não tem mais linhas" detail="A lista ficou menor. Volte ao começo para ver as partes." actions={<StatePanelAction label="Ir para o começo" onClick={() => props.onPage(0)} />} />
        : <StatePanel embedded tone="empty" title="Nenhum recebimento com estes filtros" detail="Mude o período ou os filtros. Só entram cobranças já quitadas." />) : null}
      {status === "ready" && list ? (
        <>
          <div className={compact ? "recebimentos-lista" : "process-report-table"}>
            <DenseTable
              rows={list.items} keyForRow={(row) => row.id} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(row) => props.onExpand(row.id)}
              columns={columns(currency).filter((column) => !compact || COMPACT.has(column.key))} cellTitle={(row, key) => cellText(row, key, currency)}
              renderDetail={(row) => <ReceiptDetail row={row} currency={currency} filters={props.filters} onFilters={props.onFilters} />}
            />
          </div>
          <TablePager pageSize={list.limit} pageSizeOptions={[list.limit]} onPageSize={() => undefined} rangeLabel={`${integer(list.offset + 1)}–${integer(list.offset + list.items.length)} de ${integer(list.total)}`} canPrev={list.offset > 0} canNext={list.offset + list.items.length < list.total} onPrev={() => props.onPage(Math.max(0, list.offset - list.limit))} onNext={() => props.onPage(list.offset + list.limit)} />
          <ListTotals list={list} />
        </>
      ) : null}
    </section>
  );
}

/** Os totais do recorte inteiro, como na planilha: não são a soma da página. */
function ListTotals({ list }: { readonly list: ReceiptReport }) {
  const { totals, currency } = list;
  const value = (label: string, amount: string) => <DetailProp label={label}>{formatMoney(amount, currency)}</DetailProp>;
  return (
    <div className="recebimentos-totais" data-totais-do-recorte="">
      <p className="recebimentos-atualizado">Totais de todas as páginas, com os filtros de agora</p>
      <div className="pat-ab-detail-grid pat-detalhe-fluido">
        <div className="pat-ab-detail-col">{value("Total das partes", totals.amount)}{value("Recebido", totals.received)}{value("Falta confirmar", totals.toPay)}</div>
        <div className="pat-ab-detail-col">{value("Retido", totals.retained)}{value("Devolvido", totals.refunded)}{value("Margem da plataforma", totals.platformMargin)}</div>
        <div className="pat-ab-detail-col">{value("Total cobrado", totals.gross)}{value("Tarifa", totals.gatewayFee)}</div>
        <div className="pat-ab-detail-col">{value("Imposto da nota", totals.invoiceTax)}{value("Imposto municipal", totals.municipalTax)}</div>
      </div>
    </div>
  );
}

const COMPACT: ReadonlySet<string> = new Set(["plate", "origin", "recipient", "amount", "status"]);

function columns(currency: string | null): DenseColumn<ReceiptItem>[] {
  const cell = (key: string) => (row: ReceiptItem) => cellText(row, key, currency);
  return [
    { key: "paid", header: "Pagamento", width: "92px", tabular: true, render: cell("paid") },
    { key: "origin", header: "Origem", width: "72px", render: cell("origin") },
    { key: "plate", header: "Placa", width: "84px", render: (row) => <span className="pat-mono">{cellText(row, "plate", currency)}</span> },
    { key: "recipient", header: "Destinatário", render: cell("recipient") },
    { key: "yard", header: "Pátio", width: "15%", render: cell("yard") },
    { key: "method", header: "Forma", width: "11%", render: cell("method") },
    { key: "amount", header: "Valor", width: "106px", align: "right", tabular: true, render: (row) => <b>{cellText(row, "amount", currency)}</b> },
    { key: "received", header: "Recebido", width: "106px", align: "right", tabular: true, render: cell("received") },
    { key: "status", header: "Situação", width: "112px", render: (row) => <Chip tone={STATUS_TONE[row.status]}>{STATUS_SHORT[row.status]}</Chip> },
  ];
}

function cellText(row: ReceiptItem, key: string, currency: string | null): string {
  switch (key) {
    case "origin": return row.origin === "counter" ? "Balcão" : "On-line";
    case "paid": return formatDay(row.paidOn);
    case "plate": return row.plate ?? "—";
    case "recipient": return recipientLabel(row);
    case "yard": return row.yardName;
    case "method": return methodLabel(row.method);
    case "amount": return formatMoney(row.amount, currency);
    case "received": return receivedText(row, currency);
    default: return row.holdReason ? `${STATUS_LABEL[row.status]}: ${HOLD_LABEL[row.holdReason]}` : STATUS_LABEL[row.status];
  }
}

/** A margem da plataforma não tem confirmação individual: "R$ 0,00" diria que faltou receber. */
function receivedText(row: ReceiptItem, currency: string | null): string { return row.status === "PLATFORM_MARGIN" ? "—" : formatMoney(row.receivedAmount, currency); }

function ReceiptDetail({ row, currency, filters, onFilters }: { readonly row: ReceiptItem; readonly currency: string | null; readonly filters: ReceiptFilters; readonly onFilters: (change: FilterPatch) => void }) {
  const { recipientId } = row;
  return (
    <div className="pat-ab-detail-content" data-receipt-detail="">
      <div className="pat-ab-detail-grid pat-detalhe-fluido">
        <div className="pat-ab-detail-col">
          <DetailProp label="Destinatário">{recipientLabel(row)}</DetailProp>
          <DetailProp label="Parte">{PART_LABEL[row.part]}</DetailProp>
          <DetailProp label="Origem">{row.origin === "counter" ? "Balcão" : "On-line"}</DetailProp>
          <DetailProp label="Situação">{STATUS_LABEL[row.status]}</DetailProp>
          {row.holdReason ? <DetailProp label="Motivo">{HOLD_LABEL[row.holdReason]}</DetailProp> : null}
          <DetailProp label="Confirmado em">{row.confirmedOn ? formatDay(row.confirmedOn) : "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor"><b>{formatMoney(row.amount, currency)}</b></DetailProp>
          <DetailProp label="Recebido">{receivedText(row, currency)}</DetailProp>
          <DetailProp label="Pendente">{formatMoney(row.pendingAmount, currency)}</DetailProp>
          <DetailProp label="Devolvido">{formatMoney(row.refundedAmount, currency)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Emissão">{formatDay(row.issuedOn)}</DetailProp>
          <DetailProp label="Pagamento">{formatDay(row.paidOn)}</DetailProp>
          <DetailProp label="Forma">{methodLabel(row.method)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Placa">{row.plate ?? "—"}</DetailProp>
          <DetailProp label="DRV">{row.removalNumber ?? "—"}</DetailProp>
          <DetailProp label="Pátio">{row.yardName}</DetailProp>
          <DetailProp label="Filial">{row.branchName ?? "—"}</DetailProp>
        </div>
      </div>
      {recipientId && recipientId !== filters.recipientId ? (
        <div className="pat-ab-detail-actions"><button type="button" className="pat-btn" onClick={() => onFilters({ recipientId })}>Ver só este destinatário</button></div>
      ) : null}
    </div>
  );
}

function periodOf(filters: ReceiptFilters, today: string): ReportPeriod {
  // "Este mês" vem antes de "Últimos 30 dias" no empate do dia 30: é o padrão desta tela.
  const presets = [...PERIOD_PRESETS].sort((left, right) => Number(right.key === "month") - Number(left.key === "month"));
  const preset = presets.find(({ key }) => { const range = periodRange(key, today); return range.from === filters.from && range.to === filters.to; })?.key ?? "custom";
  return { preset, from: filters.from, to: filters.to, dateType: "issue" };
}

function plural(value: number, one: string, many: string): string { return `${integer(value)} ${value === 1 ? one : many}`; }
