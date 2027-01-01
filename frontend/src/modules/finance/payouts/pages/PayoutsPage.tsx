import { Landmark, Lock, RefreshCw, TrendingDown } from "lucide-react";
import React, { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import { canAccessPayouts } from "../../../../layouts/appSidebarNav";
import { ColumnBars } from "../../../../components/charts/DayBars";
import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../../components/patterns";
import { Chip, Skeleton, Tabs } from "../../../../components/ui";
import { LegacyPayoutHistoryPanel } from "../../../legacy-archive/components/LegacyPayoutHistoryPanel";
import { canReadLegacyPayouts } from "../../../legacy-archive/legacy-payout-history.service";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { formatMoney } from "../../../patios/charges/charges.adapter";
import { formatPayoutPercentage } from "../../../patios/yards/payout-rules.service";
import { ActiveFilterChips, FiltersButton, ProcessReportStyles } from "../../../process-reports/pages/ProcessMovementsPage";
import { FilterSelect } from "../../../stock-custody/pages/StockCustodyPage";
import { PayoutRowDetail } from "../components/PayoutRowDetail";
import { HOLD_LABEL, methodLabel, MONTH_PARTS, monthLabel, paidDay, recipientLabel, STATUS_LABEL, STATUS_TONE, VIEW_LABEL } from "../payouts.labels";
import { fetchPayouts, filtersFromSearch, normalizePlate, searchFromFilters } from "../payouts.service";
import type { PayoutDetailState, PayoutFilters, PayoutList, PayoutRow, PayoutsStatus, PayoutSummary, PayoutView } from "../payouts.types";
import { usePayoutDetail, usePayouts } from "../usePayouts";

type FilterPatch = Partial<Omit<PayoutFilters, "page">>;

export function PayoutsPage() {
  const { permissions } = usePermissions();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromSearch(params), [params]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const model = usePayouts(filters);
  const opened = model.list?.items.find((row) => row.id === expandedId)?.payoutId ?? null;
  const { detail, retry } = usePayoutDetail(opened, model.context);
  const go = useCallback((next: PayoutFilters) => {
    setExpandedId(null);
    setParams(searchFromFilters(next), { replace: true });
  }, [setParams]);
  // B-LEG-M05-10 (F2) — a aba do histórico só existe para quem pode ler o acervo financeiro.
  const selectTab = (id: string) => {
    setExpandedId(null);
    setParams(id === "antigo" ? new URLSearchParams({ aba: "antigo" }) : new URLSearchParams(), { replace: true });
  };
  const archive = canReadLegacyPayouts(permissions)
    ? {
        active: params.get("aba") === "antigo",
        panel: <LegacyPayoutHistoryPanel tabs={<Tabs tabs={PAYOUT_TABS} active="antigo" onChange={selectTab} />} />,
        onSelect: selectTab,
      }
    : undefined;
  const { context } = model;
  const searchPlate = useCallback(async (query: string) => {
    const plate = normalizePlate(query);
    if (plate.length < 2) return [];
    const next = { ...filters, plate, page: 1 };
    const { total, totalAmount } = await fetchPayouts(next, context);
    if (total === 0) return [];
    const count = plural(total, ["parte", "partes"]);
    return [{
      id: `repasses-placa-${plate}`,
      label: `Repasses · ${plate} · ${count}${totalAmount === undefined ? "" : ` · ${formatMoney(totalAmount)}`}`,
      open: () => go(next),
    }];
  }, [filters, context, go]);
  usePaletteSource(!canAccessPayouts(permissions) || model.status === "forbidden" || archive?.active ? null : searchPlate);
  return (
    <PayoutsContent
      archive={archive}
      {...model} permissions={permissions} filters={filters} filtersOpen={filtersOpen} expandedId={expandedId} detail={detail}
      onFilters={(change) => go({ ...filters, ...change, page: 1 })} onPage={(page) => go({ ...filters, page })} onToggleFilters={() => setFiltersOpen((open) => !open)}
      onExpand={(id) => setExpandedId((current) => (current === id ? null : id))} onRetry={() => void model.refresh()} onRetryDetail={retry}
    />
  );
}

export type PayoutsContentProps = {
  readonly status: PayoutsStatus;
  /** Lista dos filtros de agora; `null` enquanto carrega ou quando falhou. */
  readonly list: PayoutList | null;
  /** Somas do servidor, sem filtro; `null` = não carregou (a tela mostra "—", nunca zero). */
  readonly summary: PayoutSummary | null;
  readonly stale: boolean;
  readonly updatedAt: string | null;
  readonly permissions: readonly string[];
  readonly filters: PayoutFilters;
  readonly filtersOpen: boolean;
  readonly expandedId: string | null;
  readonly detail: PayoutDetailState;
  readonly onFilters: (change: FilterPatch) => void;
  readonly onPage: (page: number) => void;
  readonly onToggleFilters: () => void;
  readonly onExpand: (id: string) => void;
  readonly onRetry: () => void;
  readonly onRetryDetail: () => void;
  /** A aba "Sistema antigo"; ausente quando a pessoa não pode ler o acervo. */
  readonly archive?: { readonly active: boolean; readonly panel: React.ReactNode; readonly onSelect: (tab: string) => void };
};

const PAYOUT_TABS = [{ id: "atual", label: "Repasses" }, { id: "antigo", label: "Sistema antigo" }];

export function PayoutsContent(props: PayoutsContentProps) {
  const forbidden = props.status === "forbidden";
  const archive = forbidden ? undefined : props.archive;
  const actions = <div className="process-report-actions"><FiltersButton open={props.filtersOpen} onToggle={props.onToggleFilters} /></div>;
  return (
    <section className="page-stack process-reports-page" data-screen="payouts">
      <ProcessReportStyles />
      {archive?.active ? null : <PageHeader kicker="FINANCEIRO" title="Repasse" subtitle="Quanto cada pátio tem a receber de cada pagamento, o que já foi repassado e o que está retido." actions={forbidden ? undefined : actions} />}
      {archive?.active ? archive.panel : forbidden ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os repasses." />
      ) : (
        <>
          {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={props.onRetry} /> : null}
          <Indicators {...props} />
          <RetainedBanner {...props} />
          <MonthlyPayoutAlerts {...props} />
          {props.summary && props.summary.months.length > 0 ? <Months {...props} summary={props.summary} /> : null}
          {props.filtersOpen ? <PayoutFilterCard {...props} /> : null}
          <PayoutsList {...props} />
        </>
      )}
    </section>
  );
}

function UpdatedLine({ at, onRefresh }: { readonly at: string | null; readonly onRefresh: () => void }) {
  const time = formatClockTime(at);
  if (!time) return null;
  return (
    <p style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, margin: 0, padding: "8px 12px", fontSize: 12, color: "var(--text-secondary)" }}>
      <span>Só pagamentos quitados · Atualizado às {time}</span>
      <button type="button" className="pat-link" onClick={onRefresh}><RefreshCw size={12} aria-hidden="true" /> Atualizar</button>
    </p>
  );
}

const INDICATORS: readonly { readonly view: PayoutView; readonly total: "toPay" | "settled" | "retained" | "monthFees"; readonly unit: readonly [string, string] }[] = [
  { view: "to_pay", total: "toPay", unit: ["parte", "partes"] },
  { view: "settled", total: "settled", unit: ["parte", "partes"] },
  { view: "retained", total: "retained", unit: ["valor parado", "valores parados"] },
  { view: "month_fees", total: "monthFees", unit: ["pagamento", "pagamentos"] },
];

function Indicators({ filters, summary, onFilters }: PayoutsContentProps) {
  return (
    <div className="pat-kpi-row pat-kpi-row--4">
      {INDICATORS.map(({ view, total, unit }) => {
        const value = summary?.[total];
        const pressed = filters.view === view;
        const alert = view === "retained" && value !== undefined && value.count > 0;
        return (
          <KpiStatCard
            key={view} value={formatMoney(value?.amount)} label={VIEW_LABEL[view]} hint={value ? plural(value.count, unit) : undefined}
            ariaLabel={`${VIEW_LABEL[view]}: ${pressed ? "mostrar todos" : "ver só estes"}`} pressed={pressed} border={pressed ? "var(--color-status-info)" : alert ? "var(--color-status-danger)" : undefined}
            onClick={() => onFilters({ view: pressed ? undefined : view })}
          />
        );
      })}
    </div>
  );
}

/** O dinheiro parado aparece sempre, com o motivo e o que resolve, mesmo com outro filtro ligado. */
function RetainedBanner({ filters, summary, onFilters }: PayoutsContentProps) {
  if (!summary || summary.retainedByReason.length === 0) return null;
  return (
    <div role="status" className="pat-banner pat-banner--warning" data-retidos="">
      <Lock size={14} aria-hidden="true" />
      <span>
        {summary.retainedByReason.map(({ reason, amount }) => <span key={reason} style={{ display: "block" }}><b>{formatMoney(amount)} retidos</b> · {HOLD_LABEL[reason].reason}. {HOLD_LABEL[reason].next}</span>)}
      </span>
      {filters.view === "retained" ? null : <button type="button" className="pat-link" onClick={() => onFilters({ view: "retained" })}>Ver os retidos</button>}
    </div>
  );
}

/** O sinal é do servidor; a tela permite conferir o mês e o pátio que o originaram. */
function MonthlyPayoutAlerts({ summary, onFilters }: PayoutsContentProps) {
  const rows = summary?.yardMonthlyPayouts?.filter((row) => row.dropAlert && row.closed) ?? [];
  if (!summary || rows.length === 0) return null;
  return (
    <section className="page-stack" aria-label="Avisos de repasse">
      {rows.map((row) => {
        const yard = summary.yards.find((item) => item.id === row.yardId)?.name ?? "Pátio não informado";
        const month = monthLabel(row.month, "long");
        return (
          <div key={`${row.yardId}:${row.month}`} role="status" className="pat-banner pat-banner--warning">
            <TrendingDown size={14} aria-hidden="true" />
            <span><b>Queda de 20% ou mais no repasse.</b> {yard} · {month}: {formatMoney(row.amount)}, ante {formatMoney(row.previousAmount)} no mês anterior.</span>
            <button type="button" className="pat-link" aria-label={`Conferir queda de ${yard}, ${month}`} onClick={() => onFilters({ yardId: row.yardId, month: row.month, view: undefined })}>Conferir</button>
          </div>
        );
      })}
    </section>
  );
}

function Months({ filters, summary, onFilters }: PayoutsContentProps & { readonly summary: PayoutSummary }) {
  return (
    <article className="pat-an-card" data-grafico-meses="">
      <div className="pat-an-card__title"><span>Para onde foi o dinheiro, por mês</span><small>clique num mês para filtrar</small></div>
      <div className="pat-dash-legend">
        {MONTH_PARTS.map(({ key, tone, label }) => <span key={key} className="pat-dash-legend__item"><i className={`pat-dash-legend__swatch ui-column-bars__bar--${tone}`} style={{ width: 8 }} aria-hidden="true" />{label}</span>)}
      </div>
      <ColumnBars
        ariaLabel="Filtrar por mês" height={122} barHeight={76} pressedKey={filters.month ?? null} onSelect={(month) => onFilters({ month: month === filters.month ? undefined : month })}
        items={summary.months.map((month) => ({
          key: month.month,
          label: `${monthLabel(month.month, "short")}\n${formatMoney(month.gross)}`,
          ariaLabel: `${monthLabel(month.month, "long")}: ${formatMoney(month.gross)} cobrados; ${MONTH_PARTS.map(({ key, label }) => `${label} ${formatMoney(month[key])}`).join("; ")}. Filtrar por este mês`,
          // O número só dá a altura da barra; o valor escrito é o do servidor.
          bars: MONTH_PARTS.map(({ key, tone }) => ({ tone, value: Number(month[key]) || null })),
        }))}
      />
    </article>
  );
}

function PayoutFilterCard({ filters, summary, onFilters }: PayoutsContentProps) {
  const months = [...new Set([
    ...(summary?.months.map(({ month }) => month) ?? []),
    ...(summary?.yardMonthlyPayouts?.map(({ month }) => month) ?? []),
  ])].sort().reverse().map((month) => ({ id: month, name: monthLabel(month, "long") }));
  return (
    <div className="pat-filter-card" id="rel-filtros" role="group" aria-label="Filtros dos repasses">
      <div className="pat-filter-grid">
        <FilterSelect id="rep-patio" label="Pátio" all="Todos os seus pátios" value={filters.yardId} options={summary?.yards ?? []} onChange={(yardId) => onFilters({ yardId })} />
        <FilterSelect id="rep-mes" label="Mês do pagamento" all="Todos os meses" value={filters.month} options={months} onChange={(month) => onFilters({ month })} />
      </div>
    </div>
  );
}

function activeChips({ filters, summary, onFilters }: PayoutsContentProps) {
  const chip = (key: string, label: string | undefined, clear: FilterPatch) => (label === undefined ? [] : [{ key, label, clear: () => onFilters(clear) }]);
  return [
    ...chip("ver", filters.view && VIEW_LABEL[filters.view], { view: undefined }),
    ...chip("patio", filters.yardId && `Pátio: ${summary?.yards.find((yard) => yard.id === filters.yardId)?.name ?? "selecionado"}`, { yardId: undefined }),
    ...chip("mes", filters.month && monthLabel(filters.month, "long"), { month: undefined }),
    ...chip("placa", filters.plate && `Placa: ${filters.plate}`, { plate: undefined }),
  ];
}

function payoutTabs(archive: NonNullable<PayoutsContentProps["archive"]>) {
  return <Tabs tabs={[{ id: "atual", label: "Repasses" }, { id: "antigo", label: "Sistema antigo" }]} active={archive.active ? "antigo" : "atual"} onChange={archive.onSelect} />;
}

const PAYOUT_SITUATIONS = ["to_pay", "settled", "retained"] as const;
const COMPACT_TABLE = "(max-width: 1200px)";

function subscribeToTableWidth(change: () => void) {
  const media = window.matchMedia?.(COMPACT_TABLE);
  media?.addEventListener("change", change);
  return () => media?.removeEventListener("change", change);
}

function PayoutsList(props: PayoutsContentProps) {
  const { filters, list, status } = props;
  const compact = useSyncExternalStore(subscribeToTableWidth, () => window.matchMedia?.(COMPACT_TABLE)?.matches ?? false, () => false);
  const filtered = Boolean(filters.view || filters.yardId || filters.plate || filters.month);
  const first = list ? (list.page - 1) * list.pageSize : 0;
  return (
    <section className="pat-table" aria-label="Repasses">
      <div className="pat-table__topbar" style={{ flexWrap: "wrap" }}>
        {props.archive ? payoutTabs(props.archive) : <div className="pat-table__title">Repasses</div>}
        <div style={{ display: "flex", gap: "var(--space-8)", alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ display: "flex", gap: "var(--space-8)", alignItems: "center" }}>
            <span>Situação</span>
            <select className="ui-input" value={PAYOUT_SITUATIONS.find((view) => view === filters.view) ?? ""}
              onChange={(event) => props.onFilters({ view: PAYOUT_SITUATIONS.find((view) => view === event.target.value) })}>
              <option value="">Todas</option>
              {PAYOUT_SITUATIONS.map((view) => <option value={view} key={view}>{VIEW_LABEL[view]}</option>)}
            </select>
          </label>
          {props.summary ? (
            <button type="button" className="pat-btn" aria-pressed={filters.view === "month_taxes"}
              aria-label={`Impostos do mês: ${formatMoney(props.summary.monthTaxes.amount)}. Filtrar a lista`}
              onClick={() => props.onFilters({ view: filters.view === "month_taxes" ? undefined : "month_taxes" })}>
              <Landmark size={14} aria-hidden="true" /> Impostos do mês: {formatMoney(props.summary.monthTaxes.amount)}
            </button>
          ) : null}
        </div>
      </div>
      <ActiveFilterChips chips={activeChips(props)} />
      {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={8} /></div> : null}
      {status === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar os repasses" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {status === "empty" ? (
        <StatePanel embedded tone="empty" title={filtered ? "Nenhum repasse com estes filtros" : "Nenhum repasse ainda"} detail={filtered ? "Mude ou limpe os filtros para ver outros repasses." : "Quando um pagamento com repasse for quitado, as partes de cada pátio aparecem aqui."} />
      ) : null}
      {status === "ready" && list ? (
        <>
          <div className="process-report-table payouts-table">
            <DenseTable
              rows={list.items} keyForRow={(row) => row.id} columns={compact ? COMPACT_COLUMNS : COLUMNS} detailColumnWidth={compact ? 30 : undefined} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(row) => props.onExpand(row.id)} cellTitle={cellText}
              renderDetail={(row) => <PayoutRowDetail row={row} state={props.detail} permissions={props.permissions} onRetry={props.onRetryDetail} />}
            />
          </div>
          <TablePager
            pageSize={list.pageSize} pageSizeOptions={[list.pageSize]} onPageSize={() => undefined} rangeLabel={`${integer(first + 1)}–${integer(first + list.items.length)} de ${integer(list.total)}${filters.plate && list.totalAmount !== undefined ? ` · Total: ${formatMoney(list.totalAmount)}` : ""}`}
            canPrev={list.page > 1} canNext={first + list.items.length < list.total} onPrev={() => props.onPage(list.page - 1)} onNext={() => props.onPage(list.page + 1)}
          />
        </>
      ) : null}
      {list && !props.stale ? <UpdatedLine at={props.updatedAt} onRefresh={props.onRetry} /> : null}
    </section>
  );
}

const cell = (key: string) => (row: PayoutRow) => cellText(row, key);
const COLUMNS: readonly DenseColumn<PayoutRow>[] = [
  { key: "date", header: "Data", width: "88px", tabular: true, render: cell("date") },
  { key: "plate", header: "Placa", width: "82px", render: cell("plate") },
  { key: "process", header: "Processo", width: "8%", render: cell("process") },
  { key: "yard", header: "Pátio", render: cell("yard") },
  { key: "recipient", header: "Recebedor", render: cell("recipient") },
  { key: "method", header: "Meio", width: "7%", render: cell("method") },
  { key: "paid", header: "Valor pago", width: "98px", align: "right", tabular: true, render: cell("paid") },
  { key: "fee", header: "Tarifa", width: "76px", align: "right", tabular: true, render: cell("fee") },
  { key: "taxes", header: "Impostos", width: "82px", align: "right", tabular: true, render: cell("taxes") },
  { key: "percentage", header: "%", width: "62px", align: "right", tabular: true, render: cell("percentage") },
  { key: "amount", header: "Parte", width: "98px", align: "right", tabular: true, render: cell("amount") },
  { key: "status", header: "Situação", width: "118px", render: (row) => <Chip tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Chip> },
];

const COMPACT_WIDTHS: Readonly<Record<string, string>> = {
  date: "16%", plate: "13%", yard: "auto", paid: "16%", amount: "15%", status: "20%",
};
const COMPACT_COLUMNS = COLUMNS.flatMap((column) => {
  const width = COMPACT_WIDTHS[column.key];
  return width ? [{ ...column, width }] : [];
});

function cellText(row: PayoutRow, key: string): string {
  switch (key) {
    case "date": return paidDay(row.paidAt, row.timezone);
    case "plate": return row.plate ?? "—";
    case "process": return row.processNumber ?? "—";
    case "yard": return row.yardName;
    case "recipient": return recipientLabel(row);
    case "method": return methodLabel(row.paymentMethod);
    case "paid": return formatMoney(row.paidAmount);
    case "fee": return formatMoney(row.gatewayFee);
    case "taxes": return formatMoney(row.taxes);
    case "percentage": return row.percentage === null ? "—" : formatPayoutPercentage(row.percentage);
    case "amount": return formatMoney(row.amount);
    default: return row.holdReason ? `${STATUS_LABEL[row.status]}: ${HOLD_LABEL[row.holdReason].reason}` : STATUS_LABEL[row.status];
  }
}

function integer(value: number): string { return value.toLocaleString("pt-BR"); }
function plural(value: number, [one, many]: readonly [string, string]): string { return `${integer(value)} ${value === 1 ? one : many}`; }
