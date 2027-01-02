import { AlertTriangle, ArrowDownRight, ArrowUpRight, Banknote, CheckCircle2, Clock, Play, Plus, SkipForward, Wallet } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { TrendChart } from "../../../../components/charts";
import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { KpiStatCard, PageHeader, StatusPill, TablePager } from "../../../../components/patterns";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { saoPauloDay } from "../../../../lib/sao-paulo-day";
import { canOpenFinanceStatement } from "../financeiro.access";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { AccountCard } from "../../accounts/components/AccountCard";
import type { FinancialAccount, FinancialAccountBalance } from "../../accounts/financial-accounts.types";
import { cashScope } from "../../dashboard/cash-scope";
import type { FinancialSummary } from "../../dashboard/financial-summary.types";
import { categoryLabel, entryText } from "../../accounts/account-statement.text";
import { EntryDetail, reconciliationPill } from "../../entries/components/EntryDetail";
import type { ReportLink } from "../financeiro.report-link";
import { FinanceiroReportButton } from "./FinanceiroReportButton";
import { TitleDetail } from "../../entries/components/TitleDetail";
import type { EntriesAggregate, FinancialEntry, ReconciliationPolicy } from "../../entries/financial-entries.types";
import { paymentMethodLabel, titleOpenBalance } from "../../entries/useFinanceActions";
import { formatBRL, formatDueDate, getTitleSourceLabel, getTitleStatusLabel, getTitleStatusTone } from "../../titles/financial-titles.adapter";
import type { FinancialTitle } from "../../titles/financial-titles.types";
import { AGGREGATE_KEYS, aggregateCount, daysUntil, focusedTitleId, isOpenTitle, isTitleFocusTarget, monthName, targetLabel, titleMatchesTarget, type FinanceState, type FinanceTab } from "../financeiro.state";
import { ClassificationNotice, EntryPanel, FleetCard } from "./financeiro.shared";
import { FinanceAccountSummary, FinanceReconciliationSummary } from "./FinanceiroSummaryPanels";
import { SingleDesignNotice } from "../../../appearance";
import { PaymentMethodSettlementBlocks } from "./financeiro.shared";
import { YardStampsEntryLink } from "../../yard-stamps/YardStampsAccess";

// B-SAN3-12b — APARÊNCIA A "Abas do Financeiro" (referência aprovada pelo dono, "Aprovo as 3":
// `docs/claude-code-handoff/screen-refs/financeiro-baixa-conta-conciliacao-3opcoes.reference.html`, opção A; padrão
// D-PADRAO-BLOCOS-CLICAVEIS de `financeiro-ab.reference.html`). VIEW PURA: os dados e as ações chegam por props do
// `FinanceiroPage`, que chama cada rota UMA vez (F14) — as aparências B e C (B-SAN3-12c) usam a mesma camada.
// Cabeçalho · 6 indicadores clicáveis (Saldo em caixa, Entradas/Saídas do mês, A receber/pagar vencido, A conciliar) ·
// faixa "Entradas × saídas · 6 meses" + "Conciliação por conta" · abas A receber / A pagar / Contas e extrato /
// Conciliação, cada uma com blocos que filtram e a lista de uma linha que abre o detalhe embaixo, um por vez.
// Todo dinheiro mostrado vem do servidor (`/financial-summary`, `/aggregate`, `/balance`); o front não soma (F8).

export type FinanceListState<T> = {
  readonly items: readonly T[];
  readonly loading: boolean;
  /** A primeira carga falhou e não há dado anterior: a lista é ERRO, nunca vazio (F9). */
  readonly failed: boolean;
  readonly total: number;
};

export type FinanceTitleListState = FinanceListState<FinancialTitle> & {
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => Promise<void>;
};

export type FinanceiroEntryMessage = {
  readonly entryId: string;
  readonly text: string;
  /** Conta desativada: o servidor só desfaz com o motivo escrito, e o detalhe abre o campo para esta ação. */
  readonly undoReasonFor?: "reverse" | "delete";
};

export type FinanceiroViewModel = {
  /** B-J4 — faixa logo abaixo do cabeçalho, igual nas três visões: baixa agrupada e caixa do dia. */
  readonly shortcuts?: ReactNode;
  /** B-LEG-M12-08bc — filtros de classificação (chips, aviso) e o bloco de classificar dentro do detalhe do título. */
  readonly classificationChips?: readonly FilterChipItem[];
  readonly classificationNotice?: string | null;
  readonly titleFilterActive?: boolean;
  readonly classificationPanel?: (title: FinancialTitle) => ReactNode;
  readonly state: FinanceState;
  readonly titleSearchSelection?: string;
  readonly onState: (next: FinanceState) => void;
  readonly summary: FinancialSummary;
  readonly summaryLoading: boolean;
  readonly summaryAllowed?: boolean;
  readonly accounts: FinanceListState<FinancialAccount>;
  readonly balances: Readonly<Record<string, FinancialAccountBalance | null>>;
  readonly receivables: FinanceTitleListState;
  readonly payables: FinanceTitleListState;
  readonly entries: FinanceListState<FinancialEntry>;
  readonly focusedEntryId?: string | null;
  readonly aggregates: Readonly<Record<string, EntriesAggregate | null>>;
  readonly focusedAggregatesLoading?: boolean;
  readonly routineAggregatesLoading?: boolean;
  readonly policy: ReconciliationPolicy;
  readonly access: {
    readonly readEntries: boolean;
    readonly readTitles: boolean;
    readonly readReceivables?: boolean;
    readonly readPayables?: boolean;
    readonly readAccounts: boolean;
    readonly pay: boolean;
    readonly createEntry: boolean;
    readonly reconcile: boolean;
    readonly createAccount: boolean;
    readonly reverse: boolean;
    readonly deleteEntry: boolean;
    readonly updateTitle: boolean;
    readonly deleteTitle: boolean;
  };
  /** Erro de carga sem dado anterior no resumo ou nas contas: a tela inteira vira o painel de erro. */
  readonly failed: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly entryBusyId: string | null;
  readonly entryMessage: FinanceiroEntryMessage | null;
  readonly onRetry: () => void;
  readonly onNewAccount: () => void;
  readonly onNewEntry: () => void;
  readonly onExpenses?: () => void;
  /** B-LEG-M13-01 (01c) — presente nas abas de títulos para quem lê o relatório; a busca é da própria visão. */
  readonly report?: { readonly link: (search: string, recorte?: "rotina") => ReportLink; readonly open: (href: string) => void };
  readonly onPay: (title: FinancialTitle, initialAccountId?: string) => void;
  /** Formulário de baixa inline da aparência B; a A ignora e conserva seu modal. */
  readonly payPanel?: { readonly titleId: string; readonly node: ReactNode } | null;
  /** Formulário de edição de título inline no detalhe (sem modal); aparece nas três aparências. */
  readonly editTitlePanel?: { readonly titleId: string; readonly node: ReactNode } | null;
  /** Formulário de conciliação dentro do detalhe (B e C, referência `detLanc`); a A conserva seu modal. */
  readonly reconcilePanel?: { readonly entryId: string; readonly node: ReactNode } | null;
  readonly onCloseReconcile?: () => void;
  readonly onReconcile: (entry: FinancialEntry, onDone?: () => void, inline?: boolean) => void;
  readonly onUnreconcile: (entry: FinancialEntry) => void;
  readonly onReverse: (entry: FinancialEntry, reason?: string) => void;
  readonly onDeleteEntry: (entry: FinancialEntry, reason?: string) => void;
  readonly onUpdateTitle: (title: FinancialTitle) => void;
  readonly onDeleteTitle: (title: FinancialTitle) => void;
};

const card = { background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 14, padding: "var(--financeiro-espaco-cartao, var(--space-16))" } as const;
const cardTitle = { fontSize: 14, fontWeight: 800, color: "var(--text-strong)", marginBottom: 2 } as const;
const cardSub = { fontSize: 11.5, color: "var(--tela-texto-4)", marginBottom: 12 } as const;
const MONTH_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

export { AGGREGATE_KEYS } from "../financeiro.state";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function normalizeSearch(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("pt-BR");
}

export function entryMatchesSearch(entry: FinancialEntry, search: string): boolean {
  const term = normalizeSearch(search);
  if (!term) return true;
  return [entryText(entry), entry.category ? categoryLabel(entry.category) : null].some((value) => normalizeSearch(value ?? "").includes(term));
}

// A baixa agrupada usa seu próprio filtro dentro da seleção.
export function titleMatchesSearch(title: FinancialTitle, search: string): boolean {
  const term = normalizeSearch(search);
  if (!term) return true;
  return [title.document, title.partyName, title.description].some((value) => normalizeSearch(value ?? "").includes(term));
}

function SkeletonRows({ columns }: { readonly columns: number }) {
  return (
    <div aria-busy="true" aria-label="Carregando">
      {Array.from({ length: 6 }).map((_, row) => (
        <div key={row} style={{ display: "flex", gap: 14, padding: "12px 18px", borderBottom: "1px solid var(--tela-neutro-fundo)" }}>
          {Array.from({ length: columns }).map((__, col) => (
            <span key={col} className="pat-skel" style={{ width: col === 1 ? "30%" : "12%", height: 12 }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export type FilterChipItem = {
  readonly key: string;
  readonly label: string;
  readonly clearLabel: string;
  readonly onClear: () => void;
};

export function FilterChips({ items }: { readonly items: readonly FilterChipItem[] }) {
  return (
    <div className="pat-filtro-chip-bar">
      {items.map((item) => (
        <span key={item.key} className="pat-filtro-chip">
          {`Filtro: ${item.label}`}
          <button type="button" onClick={item.onClear} aria-label={item.clearLabel}>
            ✕
          </button>
        </span>
      ))}
    </div>
  );
}

function BlockGroup({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="financeiro-bc__blocks" role="group" aria-label={label}>
      {children}
    </div>
  );
}

function Block({ label, count, unavailableLabel = "contagem indisponível", pressed, onClick, compact = false }: { readonly label: string; readonly count: number | null; readonly unavailableLabel?: string; readonly compact?: boolean; readonly pressed: boolean; readonly onClick: () => void }) {
  return (
    <button
      type="button"
      className={compact ? "pat-btn" : "financeiro-bc__block"}
      aria-pressed={pressed}
      aria-label={`${label}: ${count ?? unavailableLabel} — filtrar a lista`}
      onClick={onClick}
    >
      {label}
      {count !== null ? <b>{count}</b> : null}
    </button>
  );
}

export function FinanceiroViewA({
  readStatement = true, readReconciliation = true, ...model
}: FinanceiroViewModel & { readStatement?: boolean; readReconciliation?: boolean }) {
  const { state, onState, summary, access } = model;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const focusId = focusedTitleId(state);
  useEffect(() => {
    if (model.titleSearchSelection && focusId) {
      setOpenKey(focusId);
      setTitlePage(0);
    }
  }, [focusId, model.titleSearchSelection]);
  // Paginação client-side da lista de títulos (TablePager da biblioteca, como na tela-modelo `WorkOrdersPage`):
  // volta à primeira página em todo go(); trocar de página fecha o detalhe aberto.
  const [titlePage, setTitlePage] = useState(0);
  const [titlePageSize, setTitlePageSize] = useState(20);
  const [startingConference, setStartingConference] = useState(false);
  const [confirmedCount, setConfirmedCount] = useState<number | null>(null);
  const startedFromPending = useRef(false);
  const sawLoading = useRef(false);
  const conferenceEntry = useRef<string | null>(null);
  const financePage = useRef<HTMLDivElement>(null);
  const panelId = model.reconcilePanel?.entryId ?? null;
  const closeConference = () => {
    conferenceEntry.current = null;
    setStartingConference(false);
    model.onCloseReconcile?.();
  };
  const go = (next: Partial<FinanceState>) => {
    closeConference();
    setOpenKey(null);
    setTitlePage(0);
    onState({ ...state, ...next });
  };
  const toggleRow = (key: string) => {
    if (model.reconcilePanel || startingConference) closeConference();
    setOpenKey((current) => (current === key ? null : key));
  };
  const openConference = (entry: FinancialEntry) => {
    conferenceEntry.current = entry.id;
    setOpenKey(entry.id);
    model.onReconcile(entry, () => {
      if (conferenceEntry.current !== entry.id) return;
      setConfirmedCount((count) => (count ?? 0) + 1);
      advanceConference(entry);
    }, true);
  };
  const advanceConference = (entry: FinancialEntry) => {
    const index = model.entries.items.findIndex((row) => row.id === entry.id);
    const next = index >= 0 ? model.entries.items.slice(index + 1).find((row) => !row.reconciled) : undefined;
    if (next) openConference(next);
    else {
      closeConference();
      setOpenKey(null);
    }
  };
  const startConference = () => {
    startedFromPending.current = state.target === "conc:pendente";
    sawLoading.current = false;
    go({ target: "conc:pendente" });
    setStartingConference(true);
    setConfirmedCount(0);
  };
  useEffect(() => {
    if (!startingConference || !readReconciliation || !access.reconcile || state.tab !== "conc") return;
    if (model.entries.loading) {
      sawLoading.current = true;
      return;
    }
    if (!startedFromPending.current && !sawLoading.current) return;
    setStartingConference(false);
    if (model.entries.failed) return;
    const first = model.entries.items.find((entry) => !entry.reconciled);
    if (first) openConference(first);
    // A conferência inicia ao receber a primeira página já filtrada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startingConference, readReconciliation, access.reconcile, state.tab, model.entries.loading, model.entries.failed, model.entries.items]);

  useEffect(() => {
    if (panelId && conferenceEntry.current === panelId) {
      financePage.current?.querySelector<HTMLButtonElement>('.financeiro-bc__inline-form button[type="submit"]')?.focus();
    }
  }, [panelId]);

  const hasFleet = Boolean(model.summary.fleet && !model.summaryLoading && model.summaryAllowed !== false && access.readPayables);
  const header = (
    <PageHeader
      kicker="FINANCEIRO"
      title="Baixas, contas e conciliação"
      subtitle="Registre recebimentos e pagamentos, acompanhe o saldo de cada conta e concilie com o extrato do banco."
      actions={
        <>
          {model.report ? <FinanceiroReportButton link={model.report.link("")} onOpen={model.report.open} /> : null}
          <YardStampsEntryLink />
          {model.shortcuts || model.onExpenses || access.createAccount || hasFleet ? (
            <details className="financeiro-atalhos-menu" onKeyDown={(event) => {
              if (event.key === "Escape" && event.currentTarget.open) {
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}>
              <summary className="pat-btn">Mais ações</summary>
              <div className="financeiro-atalhos-menu__painel" onClick={(event) => {
                if (event.target instanceof Element && event.target.closest("a, button")) event.currentTarget.closest("details")?.removeAttribute("open");
              }}>
                {model.onExpenses ? <button type="button" className="pat-btn" onClick={model.onExpenses}>Despesas</button> : null}
                {access.createAccount ? (
                  <button type="button" className="pat-btn" onClick={model.onNewAccount}>
                    <Plus size={15} aria-hidden="true" />
                    Nova conta
                  </button>
                ) : null}
                {model.shortcuts}
                {hasFleet ? <FleetCard model={model} /> : null}
              </div>
            </details>
          ) : null}
          {access.createEntry ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={model.onNewEntry}>
              <Plus size={15} aria-hidden="true" />
              Lançamento avulso
            </button>
          ) : null}
        </>
      }
    />
  );

  if (model.failed) {
    return (
      <div data-aparencia="A" style={{ color: "var(--text-strong)" }}>
        {header}
        <StatePanel
          tone="error"
          title="Não foi possível carregar as contas e o extrato"
          detail="A consulta ao servidor falhou. Nada foi alterado. Tente de novo em instantes."
          actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />}
        />
      </div>
    );
  }

  const activeAccounts = model.accounts.items.filter((account) => account.active);
  const selectedAccount = model.accounts.items.find((account) => account.id === state.accountId);
  const selectedAccountName = state.accountId ? (model.accounts.items.find((account) => account.id === state.accountId)?.name ?? "Conta selecionada") : null;
  const accountsReady = !model.accounts.loading && !model.accounts.failed;
  const pendingCount = aggregateCount(model.aggregates[AGGREGATE_KEYS.pending]);
  const pendingAgg = model.aggregates[AGGREGATE_KEYS.pending];
  const competencia = summary.settledThisMonth.competencia;
  const mes = competencia ? monthName(competencia) : "o mês";
  const cash = cashScope(summary.cash);
  const previous = summary.cashFlow.length >= 2 ? summary.cashFlow[summary.cashFlow.length - 2] : null;
  const isPressed = (tab: FinanceTab, target: string | null) => state.tab === tab && state.target === target && state.accountId === null;

  const kpis = (
    <div className="pat-kpi-row pat-kpi-row--6 financeiro-kpis" aria-busy={model.summaryLoading ? true : undefined}>
      {model.summaryLoading ? (
        Array.from({ length: 6 }).map((_, index) => (
          <div key={index} className="pat-kpi" aria-hidden="true">
            <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
            <div className="pat-skel" style={{ width: "70%", height: 22, marginTop: 12 }} />
            <div className="pat-skel" style={{ width: "50%", height: 11, marginTop: 8 }} />
          </div>
        ))
      ) : (
        <>
          <KpiStatCard
            icon={Wallet}
            iconColor="var(--tela-info)"
            iconBg="var(--tela-info-fundo)"
            value={cash.value}
            label="Saldo em caixa"
            hint={cash.hint}
            tag={{ label: "agora", bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" }}
            pressed={isPressed("ext", null)}
            onClick={readStatement ? () => go({ tab: "ext", target: null, accountId: null }) : undefined}
            ariaLabel={`Saldo em caixa: ${cash.value}${cash.partial ? `, ${cash.hint}` : ""} — ver as contas e o extrato`}
          />
          <KpiStatCard
            icon={ArrowUpRight}
            iconColor="var(--tela-ok)"
            iconBg="var(--tela-ok-fundo-2)"
            value={formatBRL(summary.settledThisMonth.inflow)}
            label={`Entradas em ${mes}`}
            hint={previous ? `${monthName(previous.competencia)}: ${formatBRL(previous.inflow)}` : "lançamentos do mês"}
            pressed={isPressed("ext", `mes:${competencia}:in`)}
            onClick={readStatement ? () => go({ tab: "ext", target: competencia ? `mes:${competencia}:in` : null, accountId: null }) : undefined}
            ariaLabel={`Entradas em ${mes}: ${formatBRL(summary.settledThisMonth.inflow)} — ver as entradas do mês`}
          />
          <KpiStatCard
            icon={ArrowDownRight}
            iconColor="var(--tela-perigo)"
            iconBg="var(--tela-perigo-fundo)"
            value={formatBRL(summary.settledThisMonth.outflow)}
            label={`Saídas em ${mes}`}
            hint={previous ? `${monthName(previous.competencia)}: ${formatBRL(previous.outflow)}` : "lançamentos do mês"}
            pressed={isPressed("ext", `mes:${competencia}:out`)}
            onClick={readStatement ? () => go({ tab: "ext", target: competencia ? `mes:${competencia}:out` : null, accountId: null }) : undefined}
            ariaLabel={`Saídas em ${mes}: ${formatBRL(summary.settledThisMonth.outflow)} — ver as saídas do mês`}
          />
          {access.readReceivables ? (
          <KpiStatCard
            icon={AlertTriangle}
            iconColor="var(--tela-perigo-marca)"
            iconBg="var(--tela-perigo-fundo)"
            value={formatBRL(summary.receivable.overdueAmount)}
            label="A receber vencido"
            hint={`${plural(summary.receivable.overdueCount, "título", "títulos")} para cobrar ou baixar`}
            tag={{ label: plural(summary.receivable.overdueCount, "título", "títulos"), bg: "var(--tela-perigo-fundo)", fg: "var(--tela-perigo)" }}
            pressed={isPressed("rec", "venc")}
            onClick={() => go({ tab: "rec", target: "venc" })}
            ariaLabel={`A receber vencido: ${formatBRL(summary.receivable.overdueAmount)} — filtrar os títulos vencidos`}
          />
          ) : null}
          {access.readPayables ? (
          <KpiStatCard
            icon={Clock}
            iconColor="var(--tela-aviso)"
            iconBg="var(--tela-aviso-fundo)"
            value={formatBRL(summary.payable.overdueAmount)}
            label="A pagar vencido"
            hint={`${plural(summary.payable.overdueCount, "título", "títulos")} para pagar ou baixar`}
            tag={{ label: plural(summary.payable.overdueCount, "título", "títulos"), bg: "var(--tela-aviso-fundo)", fg: "var(--tela-aviso)" }}
            pressed={isPressed("pag", "venc")}
            onClick={() => go({ tab: "pag", target: "venc" })}
            ariaLabel={`A pagar vencido: ${formatBRL(summary.payable.overdueAmount)} — filtrar os títulos vencidos`}
          />
          ) : null}
          <KpiStatCard
            icon={CheckCircle2}
            iconColor="var(--tela-info)"
            iconBg="var(--tela-info-fundo)"
            value={pendingCount ?? "Indisponível"}
            label="A conciliar"
            hint={pendingAgg && pendingCount !== null ? `${formatBRL(pendingAgg.items[0]?.inflow ?? 0)} a entrar · ${formatBRL(pendingAgg.items[0]?.outflow ?? 0)} a sair` : "a contagem não está disponível"}
            pressed={isPressed("conc", "conc:pendente")}
            onClick={readReconciliation ? () => go({ tab: "conc", target: "conc:pendente", accountId: null }) : undefined}
            ariaLabel={`A conciliar: ${pendingCount === null ? "contagem indisponível" : plural(pendingCount, "lançamento", "lançamentos")} — ver a conciliação`}
          />
        </>
      )}
    </div>
  );

  const faixa = model.summaryLoading || !readStatement || !readReconciliation ? null : (
    <>
      <div style={card}>
        <div style={cardTitle}>Entradas × saídas · 6 meses</div>
        <div style={cardSub}>Clique em um mês para abrir o extrato.</div>
        <TrendChart
          type="bar"
          height={104}
          showLegend={false}
          labels={summary.cashFlow.map((point) => MONTH_SHORT[Number(point.competencia.slice(5)) - 1] ?? point.competencia)}
          valueFormat={formatBRL}
          emptyLabel="Sem lançamentos no período."
          series={[
            { id: "inflow", label: "Entradas", color: "var(--color-chart-inflow)", values: summary.cashFlow.map((point) => point.inflow) },
            { id: "outflow", label: "Saídas", color: "var(--color-chart-outflow)", values: summary.cashFlow.map((point) => point.outflow) },
          ]}
        />
        {summary.cashFlow.length > 0 ? (
          <div role="group" aria-label="Meses do fluxo de caixa" className="financeiro-resumo__meses">
            {summary.cashFlow.map((point) => {
              const target = `mes:${point.competencia}`;
              return (
                <button
                  key={point.competencia}
                  type="button"
                  className={state.tab === "ext" && state.target === target ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                  style={{ flex: 1, justifyContent: "center" }}
                  aria-pressed={state.tab === "ext" && state.target === target}
                  aria-label={`${monthName(point.competencia)}: entradas ${formatBRL(point.inflow)}, saídas ${formatBRL(point.outflow)} — ver o extrato do mês`}
                  onClick={() => go({ tab: "ext", target })}
                >
                  {MONTH_SHORT[Number(point.competencia.slice(5)) - 1] ?? point.competencia}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      <div style={card}>
        <div style={cardTitle}>Conciliação por conta</div>
        <div style={cardSub}>Lançamentos que ainda precisam de conciliação.</div>
        {!access.readAccounts ? (
          <p style={{ fontSize: 12.5, color: "var(--tela-texto-3)" }}>Seu perfil não inclui as contas desta organização.</p>
        ) : activeAccounts.length === 0 ? (
          <p style={{ fontSize: 12.5, color: "var(--tela-texto-3)" }}>{model.accounts.loading ? "Carregando…" : "Nenhuma conta cadastrada."}</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 144, overflowY: "auto" }}>
            {activeAccounts.map((account) => {
              const count = aggregateCount(model.aggregates[AGGREGATE_KEYS.account(account.id)]);
              const pressed = state.tab === "conc" && state.accountId === account.id && state.target === "conc:pendente";
              return (
                <button
                  key={account.id}
                  type="button"
                  className={pressed ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", textAlign: "left" }}
                  aria-pressed={pressed}
                  aria-label={`${account.name}: ${count === null ? "contagem indisponível" : `${count} a conciliar`} — ver a conciliação da conta`}
                  onClick={() => go({ tab: "conc", accountId: account.id, target: "conc:pendente" })}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={account.name}>
                    {account.name}
                  </span>
                  <b style={{ whiteSpace: "nowrap", marginLeft: 8 }}>{count === null ? "contagem indisponível" : `${count} a conciliar`}</b>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </>
  );

  // B-LEG-M13-08 (08a) — liquidado por meio na competência corrente; clicar filtra o extrato por aquele meio (R-1850.1).
  const meioAtivo = state.target?.startsWith("meio:") ? state.target.slice(5) : null;
  const meios = model.summaryLoading || !readStatement ? null : (
    <div style={card}>
      <div style={cardTitle}>{`Liquidado por meio de pagamento${competencia ? ` · ${monthName(competencia)}` : ""}`}</div>
      <div style={cardSub}>Clique em um meio de pagamento para filtrar o extrato.</div>
      <PaymentMethodSettlementBlocks
        settled={summary.settledByPaymentMethod}
        activeMethod={meioAtivo}
        onPick={(method) => go({ tab: "ext", target: state.target === `meio:${method}` ? null : `meio:${method}`, accountId: null })}
      />
    </div>
  );

  const openRec = model.receivables.items.filter(isOpenTitle);
  const openPag = model.payables.items.filter(isOpenTitle);
  const tabs: readonly { readonly id: FinanceTab; readonly label: string; readonly count: number | null }[] = [
    { id: "rec", label: "A receber", count: access.readReceivables && !model.receivables.failed && !model.summaryLoading && model.summaryAllowed !== false ? summary.receivable.openCount : null },
    { id: "pag", label: "A pagar", count: access.readPayables && !model.payables.failed && !model.summaryLoading && model.summaryAllowed !== false ? summary.payable.openCount : null },
    { id: "ext", label: "Contas e extrato", count: null },
    { id: "conc", label: "Conciliação", count: pendingCount },
  ];

  let intro: ReactNode = null;
  let titleQuickFilters: ReactNode = null;
  let body: ReactNode = null;
  let footer: ReactNode = null;
  let counter = "";

  if (state.tab === "rec" || state.tab === "pag") {
    const receivable = state.tab === "rec";
    const list = receivable ? model.receivables : model.payables;
    const openBase = receivable ? openRec : openPag;
    // B-LEG-M04-10 — com um título indicado no endereço (o recebimento da quitação, que nasce pago), a lista mostra esse
    // título qualquer que seja a situação; sem ele, só os em aberto, como sempre.
    const base = isTitleFocusTarget(state.target) ? list.items : openBase;
    const visible = base
      .filter((title) => titleMatchesTarget(title, state.target))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    // Contador honesto (R3(d)): com a carga completa, as linhas visíveis; incompleta, quantas há entre as carregadas e o
    // total do servidor (o idioma do extrato).
    const loadedAll = list.items.length >= list.total;
    const hasLocalFilter = Boolean(state.target);
    counter = loadedAll
      ? plural(visible.length, "resultado", "resultados")
      : hasLocalFilter
        ? `${visible.length} resultados entre ${list.items.length} títulos carregados · ${list.total} títulos no servidor (sem este filtro)`
        : `${visible.length} resultados entre ${list.items.length} títulos carregados · ${list.total} títulos no servidor`;
    if (!(receivable ? (access.readReceivables ?? access.readTitles) : (access.readPayables ?? access.readTitles))) {
      body = (
        <StatePanel
          tone="forbidden"
          embedded
          title="Acesso não permitido"
          detail="Seu perfil não inclui os títulos a receber e a pagar nesta organização. Para mais acesso, fale com o administrador da organização."
        />
      );
      counter = "";
    } else if (list.loading) {
      body = <SkeletonRows columns={6} />;
    } else if (list.failed) {
      body = (
        <StatePanel
          tone="error"
          embedded
          title="Não foi possível carregar os títulos"
          detail="A consulta ao servidor falhou. Nada foi alterado."
          actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />}
        />
      );
      counter = "";
    } else {
      const today = new Date();
      const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
      const count = (target: string) => openBase.filter((title) => titleMatchesTarget(title, target, todayIso)).length;
      const complete = list.items.length >= list.total;
      // Com filtro de classificação o total da organização não vale para esta lista: conta só o que foi carregado.
      const overdueCount = model.titleFilterActive ? (complete ? count("venc") : null) : (model.summaryLoading || model.summaryAllowed === false) ? null : receivable ? summary.receivable.overdueCount : summary.payable.overdueCount;
      titleQuickFilters = (
        <div className="financeiro-filtros-rapidos" role="group" aria-label="Filtros rápidos">
          {[
            ["venc", "Vencidos"],
            ["hoje", "Vencem hoje"],
            ["sem7", "Próximos 7 dias"],
            ["parcial", receivable ? "Recebidos em parte" : "Pagos em parte"],
          ].map(([target, label]) => (
            <Block
              compact
              key={target}
              label={label}
              count={target === "venc" ? overdueCount : complete ? count(target) : null}
              unavailableLabel={target === "venc" || complete ? "contagem indisponível" : "contagem disponível depois de carregar todos os títulos"}
              pressed={state.target === target}
              onClick={() => go({ target: state.target === target ? null : target })}
            />
          ))}
          <Block
            compact
            label="Sem centro de custo"
            count={null}
            unavailableLabel="títulos a classificar"
            pressed={Boolean(state.withoutCostCenter)}
            onClick={() => go({ withoutCostCenter: !state.withoutCostCenter, classification: null })}
          />
        </div>
      );
      intro = (
        <>
          <ClassificationNotice text={model.classificationNotice} />
          {summary.cheques.linkedPendingCount > 0 ? (
            <p style={{ fontSize: 12, color: "var(--tela-info-texto)", margin: "8px 18px 0", display: "flex", gap: 6, alignItems: "center" }}>
              <Banknote size={14} aria-hidden="true" />
              {`${formatBRL(summary.cheques.linkedPendingAmount)} em ${plural(summary.cheques.linkedPendingCount, "cheque vinculado", "cheques vinculados")} a títulos aguardam compensação: esses títulos baixam sozinhos quando o cheque compensar.`}
            </p>
          ) : null}
        </>
      );
      if (base.length === 0 && !model.titleFilterActive) {
        body = (
          <StatePanel
            tone="empty"
            embedded
            title={list.items.length === 0 ? "Nenhum título em aberto" : "Tudo baixado"}
            detail={list.items.length === 0 ? "Os títulos emitidos aparecem aqui para a baixa." : "Não há título em aberto nesta direção."}
          />
        );
      } else if (visible.length === 0) {
        body = <StatePanel tone="empty" embedded title="Nada para este filtro" detail="Remova o filtro para ver todos os títulos em aberto." actions={<StatePanelAction label="Remover o filtro" variant="secondary" onClick={() => go({ target: null, classification: null, withoutCostCenter: false })} />} />;
      } else {
        const maxPage = Math.max(0, Math.ceil(visible.length / titlePageSize) - 1);
        const page = Math.min(titlePage, maxPage);
        const start = page * titlePageSize;
        const end = Math.min(start + titlePageSize, visible.length);
        const changePage = (next: number) => {
          setOpenKey(null);
          setTitlePage(next);
        };
        footer = (
          <TablePager
            pageSize={titlePageSize}
            onPageSize={(size) => {
              setOpenKey(null);
              setTitlePageSize(size);
              setTitlePage(0);
            }}
            rangeLabel={
              loadedAll
                ? `${start + 1}–${end} de ${visible.length} resultados carregados`
                : `${start + 1}–${end} de ${visible.length} resultados carregados · ${list.total} títulos no servidor${hasLocalFilter ? " (sem este filtro)" : ""}`
            }
            onPrev={() => changePage(Math.max(0, page - 1))}
            onNext={() => changePage(Math.min(maxPage, page + 1))}
            canPrev={page > 0}
            canNext={end < visible.length}
          />
        );
        body = (
          <TitlesTable
            rows={visible.slice(start, end)}
            receivable={receivable}
            openKey={openKey}
            onToggle={toggleRow}
            renderDetail={(title) => (
              <div>
                <TitleDetail
                  title={title}
                  canPay={access.pay}
                  canUpdate={access.updateTitle}
                  canDelete={access.deleteTitle}
                  onPay={() => model.onPay(title)}
                  onUpdate={() => model.onUpdateTitle(title)}
                  onDelete={() => model.onDeleteTitle(title)}
                />
                {model.classificationPanel?.(title)}
                {model.editTitlePanel?.titleId === title.id ? <div className="financeiro-bc__inline-form">{model.editTitlePanel.node}</div> : null}
              </div>
            )}
          />
        );
      }
      if (list.hasMore) {
        // R3(f): o servidor entrega no máximo 100 por pedido; este botão é o caminho honesto até os títulos restantes.
        const remaining = list.total - list.items.length;
        footer = (
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>{footer}</div>
            <button type="button" className="pat-btn" style={{ margin: "8px 18px" }} disabled={list.loadingMore} onClick={() => void list.loadMore()}>
              {list.loadingMore ? "Carregando…" : `Carregar mais títulos (${remaining} restantes)`}
            </button>
          </div>
        );
      }
    }
  } else {
    const accountName = (id: string) => model.accounts.items.find((account) => account.id === id)?.name ?? null;
    if (state.tab === "ext") {
      intro = readStatement && access.readAccounts && access.readEntries && model.accounts.items.length > 0 ? (
        <>
          <div role="group" aria-label="Contas — clique para ver o extrato da conta" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 10, padding: "12px 18px 0" }}>
            {model.accounts.items.map((account) => (
              <AccountCard
                key={account.id}
                account={account}
                balance={model.balances[account.id]}
                pendingCount={aggregateCount(model.aggregates[AGGREGATE_KEYS.account(account.id)])}
                selected={state.accountId === account.id}
                onSelect={() => go({ accountId: state.accountId === account.id ? null : account.id })}
              />
            ))}
          </div>
          {selectedAccount ? (
            <div className="financeiro-conta-detalhe">
              {!selectedAccount.active ? <p className="pat-banner pat-banner--info">Conta desativada, disponível para consulta.</p> : null}
              <FinanceAccountSummary model={model} selected={selectedAccount} go={go} showReconciliation={readReconciliation} />
            </div>
          ) : null}
        </>
      ) : null;
    } else {
      intro = (
        <>
          {readReconciliation && access.readEntries ? (
            <section className="financeiro-conta-detalhe" aria-label="Conferência dos lançamentos">
              {access.reconcile && !model.entries.failed && !model.entries.loading ? (
                <button type="button" className="pat-btn pat-btn--primary" onClick={startConference}>
                  <Play size={14} aria-hidden="true" /> Começar a conferência
                </button>
              ) : null}
              {confirmedCount !== null ? (
                <p className="pat-cell-muted" role="status">
                  {pendingCount === null ? `Conferidos nesta sessão: ${confirmedCount}` : `Conferidos nesta sessão: ${confirmedCount} de ${confirmedCount + pendingCount}`}
                </p>
              ) : null}
              <FinanceReconciliationSummary model={model} canOpenStatement={readStatement && access.readAccounts} go={go} />
            </section>
          ) : null}
          <BlockGroup label="Situação da conciliação — clique para filtrar">
          {[
            ["conc:pendente", "A conciliar", AGGREGATE_KEYS.pending],
            ["conc:valor", "Com ressalva · valor", AGGREGATE_KEYS.value],
            ["conc:data", "Com ressalva · data", AGGREGATE_KEYS.date],
            ["conc:conciliado", "Conciliados", AGGREGATE_KEYS.reconciled],
          ].map(([target, label, key]) => (
            <Block key={target} label={label} count={aggregateCount(model.aggregates[key])} pressed={state.target === target} onClick={() => go({ target: state.target === target ? null : target })} />
          ))}
          </BlockGroup>
        </>
      );
    }
    counter = plural(model.entries.items.length, "lançamento", "lançamentos");
    if (state.tab === "ext" && !canOpenFinanceStatement("A", access)) {
      // E2/R10: sem `financial_accounts:read` a aba das contas é ACESSO NÃO PERMITIDO, nunca um vazio de cadastro.
      body = (
        <StatePanel
          tone="forbidden"
          embedded
          title="Acesso não permitido"
          detail={access.readAccounts
            ? "Seu perfil não inclui os lançamentos desta organização. Para mais acesso, fale com o administrador da organização."
            : "Seu perfil não inclui as contas desta organização. Para mais acesso, fale com o administrador da organização."}
        />
      );
      counter = "";
    } else if (state.tab === "ext" && state.accountId && accountsReady && !selectedAccount) {
      body = (
        <StatePanel
          tone="error"
          embedded
          title="Conta não encontrada"
          detail="Não foi possível localizar a conta indicada no endereço."
          actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />}
        />
      );
      counter = "";
    } else if (state.tab === "ext" && accountsReady && model.accounts.items.length === 0) {
      body = (
        <StatePanel
          tone="empty"
          embedded
          title="Cadastre a primeira conta"
          detail={
            access.createAccount
              ? "Banco, caixa ou carteira digital: a baixa precisa de uma conta para lançar o dinheiro e mostrar o extrato."
              : "Banco, caixa ou carteira digital: a baixa precisa de uma conta. Peça ao Financeiro para cadastrar."
          }
          actions={access.createAccount ? <StatePanelAction label="Cadastrar a primeira conta" onClick={model.onNewAccount} /> : undefined}
        />
      );
      counter = "";
    } else if (!access.readEntries) {
      body = (
        <StatePanel
          tone="forbidden"
          embedded
          title="Acesso não permitido"
          detail="Seu perfil não inclui os lançamentos desta organização. Para mais acesso, fale com o administrador da organização."
        />
      );
      counter = "";
    } else if (model.entries.loading) {
      body = <SkeletonRows columns={6} />;
    } else if (model.entries.failed) {
      body = (
        <StatePanel
          tone="error"
          embedded
          title="Não foi possível carregar o extrato"
          detail="A consulta ao servidor falhou. Nada foi alterado."
          actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />}
        />
      );
      counter = "";
    } else if (model.entries.items.length === 0) {
      body =
        state.target || state.accountId ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nada para este filtro"
            detail="Remova o filtro para ver mais lançamentos."
            actions={<StatePanelAction label="Remover o filtro" variant="secondary" onClick={() => go({ target: null, accountId: null })} />}
          />
        ) : (
          <StatePanel tone="empty" embedded title="Nenhum lançamento ainda" detail="As baixas registradas aparecem aqui, no extrato da conta." />
        );
    } else {
      body = (
        <EntriesTable
          rows={model.entries.items}
          focusedEntryId={model.focusedEntryId}
          accountName={accountName}
          openKey={openKey}
          onToggle={toggleRow}
          renderDetail={(entry) => (
            access.reconcile && model.reconcilePanel?.entryId === entry.id ? (
              <EntryPanel model={model} entry={entry} accountName={accountName(entry.accountId)} onReconcile={() => openConference(entry)}>
                {conferenceEntry.current === entry.id ? (
                  <div className="pat-ab-detail-actions">
                    <button type="button" className="pat-btn" onClick={() => advanceConference(entry)}>
                      <SkipForward size={14} aria-hidden="true" /> Pular
                    </button>
                  </div>
                ) : null}
              </EntryPanel>
            ) : <EntryDetail
              entry={entry}
              accountName={accountName(entry.accountId)}
              canReconcile={access.reconcile}
              canUnreconcile={model.policy.canUnreconcile}
              canReverse={access.reverse}
              canDelete={access.deleteEntry}
              busy={model.entryBusyId === entry.id}
              message={model.entryMessage?.entryId === entry.id ? model.entryMessage.text : null}
              onReconcile={() => model.onReconcile(entry, undefined, state.tab === "ext" && state.accountId !== null)}
              onUnreconcile={() => model.onUnreconcile(entry)}
              undoReasonFor={model.entryMessage?.entryId === entry.id ? model.entryMessage.undoReasonFor : undefined}
              onReverse={(reason) => model.onReverse(entry, reason)}
              onDelete={(reason) => model.onDeleteEntry(entry, reason)}
            />
          )}
        />
      );
    }
    if (model.entries.total > model.entries.items.length && model.entries.items.length > 0) {
      const qualifier = model.focusedEntryId ? "carregados" : "mais recentes";
      counter = `${model.entries.items.length} ${qualifier} de ${model.entries.total} lançamentos`;
    }
  }

  const filterChips: FilterChipItem[] = [];
  if (selectedAccountName && (state.tab === "ext" || state.tab === "conc")) {
    filterChips.push({
      key: "account",
      label: `Conta: ${selectedAccountName}`,
      clearLabel: "Remover o filtro de conta",
      onClear: () => go({ accountId: null }),
    });
  }
  if (state.target && !(state.tab === "conc" && state.target.startsWith("conc:"))) {
    const label = targetLabel(state.target);
    filterChips.push({
      key: "target",
      label,
      clearLabel: `Remover o filtro ${label}`,
      onClear: () => go({ target: null }),
    });
  }
  if (state.tab === "rec" || state.tab === "pag") filterChips.push(...(model.classificationChips ?? []));
  return (
    <div data-aparencia="A" ref={financePage} className="financeiro-painel-a" style={{ color: "var(--text-strong)" }}>
      {header}
      <SingleDesignNotice screenKey="financeiro" />
      {model.stale ? <StaleDataBanner lastUpdatedAt={model.lastUpdatedAt} onRetry={model.onRetry} /> : null}
      {access.readAccounts && accountsReady && activeAccounts.length === 0 && state.tab !== "ext" ? (
        <div className="pat-banner pat-banner--warning" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>Nenhuma conta cadastrada. A baixa precisa de uma conta (banco, caixa ou carteira digital) para lançar o dinheiro.</span>
          {access.createAccount ? (
            <button type="button" className="pat-link" onClick={model.onNewAccount}>
              Cadastrar a primeira conta
            </button>
          ) : (
            <span>Peça ao Financeiro para cadastrar.</span>
          )}
        </div>
      ) : null}
      {model.summaryAllowed !== false ? (
        <>
          {kpis}
          {faixa || meios ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))", gap: "var(--space-16)", marginBottom: "var(--space-16)" }}>
              {faixa}
              {meios}
            </div>
          ) : null}
        </>
      ) : null}
      <div className="pat-table">
        <div className="pat-table__topbar financeiro-lista-barra">
          <div className="pat-os-tabs" role="tablist" aria-label="Seções do Financeiro">
            {tabs.filter((item) => item.id === "rec" ? (access.readReceivables ?? access.readTitles) : item.id === "pag" ? (access.readPayables ?? access.readTitles) : item.id === "ext" ? readStatement : readReconciliation).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={state.tab === item.id}
                className={state.tab === item.id ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => go({ tab: item.id, target: null })}
              >
                {item.label}
                {item.count !== null ? <span style={{ marginLeft: 6, fontWeight: 800 }}>{item.count}</span> : null}
              </button>
            ))}
          </div>
          {titleQuickFilters}
          <span className="pat-table__count">{counter}</span>
        </div>
        {intro}
        {filterChips.length > 0 ? <FilterChips items={filterChips} /> : null}
        {body}
        {footer}
      </div>
    </div>
  );
}

export function TitlesTable({
  rows,
  receivable,
  openKey,
  onToggle,
  renderDetail,
}: {
  readonly rows: readonly FinancialTitle[];
  /** `null` combina recebíveis e pagáveis, como na aparência B. */
  readonly receivable: boolean | null;
  readonly openKey: string | null;
  readonly onToggle: (key: string) => void;
  readonly renderDetail: (title: FinancialTitle) => ReactNode;
}) {
  const columns: DenseColumn<FinancialTitle>[] = [
    {
      key: "doc",
      header: "Documento",
      width: "var(--financeiro-col-documento, 18%)",
      render: (t) => {
        const document = (
          <>
            {t.document ?? <span className="pat-cell-muted">sem documento</span>}
            {t.installmentLabel ? <span className="pat-cell-muted">{` · ${t.installmentLabel}`}</span> : null}
          </>
        );
        if (receivable !== null) return document;
        // Lista mista (aparências B e C): o ícone diz a direção de cada linha, como na referência.
        const incoming = t.direction === "receivable";
        const Icon = incoming ? ArrowUpRight : ArrowDownRight;
        return (
          <>
            <span className={incoming ? "financeiro-bc__dir financeiro-bc__dir--in" : "financeiro-bc__dir financeiro-bc__dir--out"} title={incoming ? "A receber" : "A pagar"}>
              <Icon size={13} aria-label={incoming ? "A receber" : "A pagar"} />
            </span>
            <span className="financeiro-bc__doc">{document}</span>
          </>
        );
      },
    },
    {
      key: "party",
      header: receivable === null ? "Cliente ou fornecedor" : receivable ? "Cliente" : "Fornecedor",
      // B-LEG-M04-10 — a origem do título na MESMA linha, depois do nome (texto inline; a célula corta com reticências).
      render: (t) => {
        const origin = getTitleSourceLabel(t.sourceType);
        return (
          <>
            <span>{t.partyName}</span>
            {origin ? <span className="pat-cell-muted">{` · ${origin}`}</span> : null}
          </>
        );
      },
    },
    {
      key: "due",
      header: "Vencimento",
      width: "var(--financeiro-col-data, 16%)",
      render: (t) => {
        const days = daysUntil(t.dueDate);
        const tag = days < 0 ? { text: `vencido · ${-days} d`, color: "var(--tela-perigo)" } : days === 0 ? { text: "hoje", color: "var(--tela-aviso)" } : { text: `em ${days} d`, color: "var(--tela-texto-3)" };
        return (
          <>
            {formatDueDate(t.dueDate)} <span className="financeiro-prazo" style={{ fontSize: 10.5, fontWeight: 800, color: tag.color, marginLeft: 6 }}>{tag.text}</span>
          </>
        );
      },
    },
    { key: "amount", header: "Valor", width: "var(--financeiro-col-valor, 12%)", align: "right", tabular: true, render: (t) => formatBRL(t.amount) },
    {
      key: "open",
      header: "Saldo em aberto",
      width: "var(--financeiro-col-valor, 13%)",
      align: "right",
      tabular: true,
      render: (t) => <span style={{ color: (receivable ?? t.direction === "receivable") ? "var(--tela-ok-marca)" : "var(--tela-perigo)" }}>{formatBRL(titleOpenBalance(t))}</span>,
    },
    {
      key: "status",
      header: "Situação",
      width: "var(--financeiro-col-situacao, 13%)",
      render: (t) => {
        const tone = t.overdue ? { bg: "var(--tela-perigo-fundo)", color: "var(--tela-perigo-marca)" } : getTitleStatusTone(t.status);
        return <StatusPill sm label={t.overdue ? "Vencido" : getTitleStatusLabel(t.status)} bg={tone.bg} fg={tone.color} />;
      },
    },
  ];
  return (
    <div className="financeiro-lista-titulos">
      <DenseTable
        columns={columns}
        rows={rows}
        keyForRow={(t) => t.id}
        sort={null}
        onSort={() => undefined}
        onRowClick={(t) => onToggle(t.id)}
        expandedKey={openKey}
        renderDetail={renderDetail}
        cellTitle={(t, key) => {
          if (key === "doc") return [t.document, t.installmentLabel].filter(Boolean).join(" · ") || undefined;
          if (key !== "party") return undefined;
          const origin = getTitleSourceLabel(t.sourceType);
          return origin ? `${t.partyName} · ${origin}` : t.partyName;
        }}
      />
    </div>
  );
}

export function EntriesTable({
  rows,
  focusedEntryId,
  accountName,
  openKey,
  onToggle,
  renderDetail,
}: {
  readonly rows: readonly FinancialEntry[];
  readonly focusedEntryId?: string | null;
  readonly accountName: (id: string) => string | null;
  readonly openKey: string | null;
  readonly onToggle: (key: string) => void;
  readonly renderDetail: (entry: FinancialEntry) => ReactNode;
}) {
  const columns: DenseColumn<FinancialEntry>[] = [
    { key: "date", header: "Data", width: "var(--financeiro-col-data, 11%)", render: (e) => formatDueDate(saoPauloDay(e.occurredAt)) },
    {
      key: "desc",
      header: "Descrição",
      render: (e) => (
        <>
          {e.id === focusedEntryId ? (
            <><StatusPill sm label="Lançamento da quitação" bg="var(--color-neutral-50)" fg="var(--color-core-primary)" />{" "}</>
          ) : null}
          {entryText(e)}
        </>
      ),
    },
    { key: "account", header: "Conta", width: "16%", render: (e) => accountName(e.accountId) ?? <span className="pat-cell-muted">conta não listada</span> },
    { key: "method", header: "Meio", width: "11%", render: (e) => paymentMethodLabel(e.paymentMethod) },
    {
      key: "amount",
      header: "Valor",
      width: "var(--financeiro-col-valor, 13%)",
      align: "right",
      tabular: true,
      render: (e) => <b style={{ color: e.direction === "in" ? "var(--tela-ok-marca)" : "var(--tela-perigo)" }}>{`${e.direction === "in" ? "+" : "−"}${formatBRL(e.amount)}`}</b>,
    },
    { key: "conc", header: "Conciliação", width: "var(--financeiro-col-situacao, 17%)", render: (e) => reconciliationPill(e) },
  ];
  return (
    <div className="financeiro-lista-lancamentos">
      <DenseTable
        columns={columns}
        rows={rows}
        keyForRow={(e) => e.id}
        sort={null}
        onSort={() => undefined}
        onRowClick={(e) => onToggle(e.id)}
        expandedKey={openKey}
        renderDetail={renderDetail}
        cellTitle={(e, key) => (key === "desc" ? entryText(e) : key === "account" ? (accountName(e.accountId) ?? undefined) : undefined)}
      />
    </div>
  );
}
