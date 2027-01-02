import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useOutletContext } from "react-router-dom";

import { StatePanel } from "../../../components/patterns";
import { Alert, Modal } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { YARD_CASH_PATH, canAccessFinancialClassifications, canAccessMoneyReports, canAccessYardCash } from "../../../layouts/appSidebarNav";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { canAccessGovernedMenuPath, type ReportNavigationOutletContext } from "../../navigation/report-navigation.access";
import { ExpenseManagementModal } from "../expenses/ExpenseManagementModal";
import { FieldExpensesPage } from "../expenses/FieldExpensesPage";
import { NovaContaModal } from "../accounts/components/NovaContaModal";
import { AccountStatementPage } from "../accounts/AccountStatementPage";
import { AccountsPage } from "../accounts/AccountsPage";
import { getFinancialAccountBalance } from "../accounts/financial-accounts.service";
import type { FinancialAccountBalance } from "../accounts/financial-accounts.types";
import { useFinancialAccounts } from "../accounts/useFinancialAccounts";
import { FleetCardsPage, canOpenFleetCards } from "../fleet-cards/FleetCardsPage";
import { useFinancialSummary } from "../dashboard/useFinancialSummary";
import { canOpenFinanceSubscreen, FINANCE_SUBSCREENS, FINANCE_TITLE_SCREENS, hasFinanceTitleScreen, holdsMoneyReportsOnlyForAccounts } from "../screen-access";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { useFinancialCategories } from "../classifications/useFinancialCategories";
import { FINANCIAL_REPORT_LINK_ROUTE, financialReportLink } from "./financeiro.report-link";
import { BaixaForm } from "../entries/components/BaixaForm";
import { ConciliarForm } from "../entries/components/ConciliarForm";
import { EditTitleForm } from "../entries/components/EditTitleForm";
import { LancamentoAvulsoForm } from "../entries/components/LancamentoAvulsoForm";
import { financeErrorMessage, financeErrorReason } from "../entries/finance-errors";
import type { EntriesAggregateQuery, FinancialEntry } from "../entries/financial-entries.types";
import { useEntriesAggregate } from "../entries/useEntriesAggregate";
import { FinancialArchivePage } from "../financial-archive/FinancialArchivePage";
import { ProjectedCashFlowPage } from "../projected-cash-flow/ProjectedCashFlowPage";
import { PROJECTED_CASH_FLOW_PERMISSIONS } from "../projected-cash-flow/projected-cash-flow.service";
import { FinancialResultPage } from "../reports/FinancialResultPage";
import { FINANCIAL_RESULT_PERMISSIONS } from "../reports/financial-result.service";
import { formatMoneyInput, parseMoneyInput, reconcilePayloadFor, useFinanceActions } from "../entries/useFinanceActions";
import { useFinancialEntries } from "../entries/useFinancialEntries";
import { useReconciliationPolicy } from "../entries/useReconciliationPolicy";
import { BaixaAgrupadaModal } from "../settlement-batch/BaixaAgrupadaModal";
import { usePaletteSource } from "../../../components/command-palette/sources";
import { listFinancialTitlesFromApi } from "../titles/financial-titles.service";
import { FinanceiroAtalhos, useFinanceCashBoard, type FinanceShortcutLink } from "../settlement-batch/FinanceiroAtalhos";
import { SettlementsPage, settlementViewOf } from "../settlements/SettlementsPage";
import { TitleHistory } from "../titles/TitleHistory";
import { BATCH_SIDES, canOpenBatch } from "../settlement-batch/settlement-batch.logic";
import type { FinancialTitle } from "../titles/financial-titles.types";
import { NovoTituloModal } from "../titles/components/NovoTituloModal";
import { useFinancialTitles, useTitleClassificationOptions } from "../titles/useFinancialTitles";
import { canOpenFinanceStatement, financeReadAccess } from "./financeiro.access";
import { classificationKind, entriesFiltersFor, financeStateSearch, focusedStatementEntryId, focusedTitleId, fourteenDayRange, pendingAgeRange, readFinanceState, sixMonthRange, useLastGood, type FinanceState, type PendingAgeKey } from "./financeiro.state";
import { YardStampsEntryProvider, isYardStampsSearch } from "../yard-stamps/YardStampsAccess";
import { YardStampsPage } from "../yard-stamps/YardStampsPage";
import { AGGREGATE_KEYS, FinanceiroViewA, type FinanceiroEntryMessage, type FinanceiroViewModel } from "./views/FinanceiroViewA";
import { TitleClassification } from "./views/financeiro.shared";

const SITUATION_QUERIES: Readonly<Record<string, EntriesAggregateQuery>> = {
  [AGGREGATE_KEYS.pending]: { groupBy: "none", reconciled: false },
  [AGGREGATE_KEYS.reconciled]: { groupBy: "none", reconciled: true },
  [AGGREGATE_KEYS.value]: { groupBy: "none", reconciled: true, divergenceType: "value" },
  [AGGREGATE_KEYS.date]: { groupBy: "none", reconciled: true, divergenceType: "date" },
};

// B-SAN3-12b — o Financeiro em `/finance`: BAIXA do título, CONTAS com extrato e saldo, e CONCILIAÇÃO (plano B-SAN3-12,
// referência aprovada `screen-refs/financeiro-baixa-conta-conciliacao-3opcoes.reference.html`). Esta página é o
// CONTÊINER do desenho único (B-CONFIGURACOES-USUARIO, F7: `FinanceiroViewA`): chama UMA vez cada rota
// (resumo, contas e saldos, títulos a receber e a pagar, extrato, agregados, política — F14), guarda o estado navegável
// na querystring (`?aba=…&conta=…&filtro=…`) e entrega dados e ações a uma view PURA. O painel de resumo que vivia
// aqui foi absorvido por ela (indicadores e fluxo de 6 meses). Estados §7: carregando, vazio, erro, acesso não permitido
// (rota guardada por `financial_entries:read`; abas guardadas pela leitura de títulos/contas) e dados desatualizados.

/** Falha ao estornar ou excluir: na conta desativada o servidor pede o motivo, e o detalhe abre o campo dele. */
function undoFailure(entryId: string, action: "reverse" | "delete", error: unknown): FinanceiroEntryMessage {
  const text = financeErrorMessage(error);
  return financeErrorReason(error) === "undo_reason_required" ? { entryId, text, undoReasonFor: action } : { entryId, text };
}

/** `?aba=sem-patio` é uma tela própria (B-SEG-FINANCEIRO-CARIMBO F2): não carrega o resumo, as contas nem as listas daqui. */
export function FinanceiroPage() {
  const { search } = useLocation();
  const { permissions } = usePermissions();
  if (isYardStampsSearch(search)) return <YardStampsPage />;
  const settlements = settlementViewOf(search);
  if (settlements) return <SettlementsPage view={settlements} />;
  const tab = new URLSearchParams(search).get("aba");
  if (tab === "gastos-de-campo") {
    if (permissions.includes("expense_report:read")) return <FieldExpensesPage />;
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui a consulta de gastos de campo." />;
  }
  const screen = Object.entries(FINANCE_SUBSCREENS).find(([, entry]) => entry.tab === tab || (entry.tab === "extrato" && tab === "ext"));
  if (screen && !canOpenFinanceSubscreen(permissions, screen[0] as keyof typeof FINANCE_SUBSCREENS)) {
    const requiresEntries = screen[0] === "statement" || screen[0] === "reconciliation";
    const detail = requiresEntries && !permissions.includes("financial_entries:read")
      ? "Seu perfil não inclui os lançamentos desta organização. Para mais acesso, fale com o administrador da organização."
      : "Seu perfil não inclui esta tela do Financeiro.";
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail={detail} />;
  }
  if (tab === "cartoes-da-frota") return <FleetCardsPage />;
  if (tab === "contas") return <AccountsPage />;
  if (tab === "extrato") return <AccountStatementPage />;
  if (tab === "arquivo") return <FinancialArchivePage />;
  if (tab === "projecao" || tab === "fluxo") return <ProjectedCashFlowPage />;
  if (tab === "resultado" || tab === "res") return <FinancialResultPage />;
  return (
    <YardStampsEntryProvider>
      <FinanceiroTabs />
    </YardStampsEntryProvider>
  );
}

function FinanceiroTabs() {
  const location = useLocation();
  const navigate = useNavigate();
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();
  const { session } = useAuth();
  const { can, permissions, screenAccessLoading } = usePermissions();
  const [expensesOpen, setExpensesOpen] = useState(false);
  const canOpenExpenses = can("expense_policy:read") || can("expense_report:read") || can("expense_report:read_own") || can("expense_report:create");
  const expenseParams = new URLSearchParams(location.search);
  const linkedReport = expenseParams.get("expenseReport");
  const linkedExpense = expenseParams.get("expenseItem");
  const openLinkedExpense = Boolean(linkedReport && linkedExpense && (can("expense_report:read") || can("expense_report:read_own")));
  const state = readFinanceState(location.search);

  const canReadTitle = (direction: FinancialTitle["direction"]) =>
    can("financial_titles:read") || can(direction === "receivable" ? "financial_receivables:read" : "financial_payables:read");
  const legacy = session?.user.backendRoles?.some((role) => role.startsWith("legacy_")) ?? false;
  const canAccessReceivables = hasFinanceTitleScreen(permissions, session?.user.backendRoles, "receivable");
  const canAccessPayables = hasFinanceTitleScreen(permissions, session?.user.backendRoles, "payable");
  let readReceivables = canAccessReceivables && canReadTitle("receivable");
  let readPayables = canAccessPayables && canReadTitle("payable");
  const access = {
    ...financeReadAccess(can),
    readTitles: readReceivables || readPayables,
    readReceivables,
    readPayables,
    pay: can("financial_entries:create"),
    createEntry: can("financial_entries:create"),
    reconcile: canOpenFinanceSubscreen(permissions, "reconciliation") && can("financial_entries:update"),
    createAccount: can("financial_accounts:create"),
    unlinkCheque: can("cheques:unlink_title"),
    // E2/R5: cancelar o cheque já desvinculado — o gate exato da rota POST /cheques/:id/cancel.
    cancelCheque: can("cheques:update"),
    // B-J4-FINANCEIRO-DIA: estorno segue a permissão efetiva `financial_entries:reverse` (nunca o nome do papel).
    // super_admin/platform_admin ficam sem ela (catálogo em modo memória + DELETE migration + censo).
    reverse: can("financial_entries:reverse"),
    deleteEntry: can("financial_entries:update"),
    updateTitle: can("financial_titles:update"),
    deleteTitle: can("financial_titles:delete"),
  };

  const readStatement = canOpenFinanceSubscreen(permissions, "statement");
  const readReconciliation = canOpenFinanceSubscreen(permissions, "reconciliation");
  const summaryAllowed = access.readEntries && (!legacy || can("screen:finance.dashboard"));
  const summary = useFinancialSummary(summaryAllowed);
  const canOpenStatement = readStatement && canOpenFinanceStatement("A", access);
  const accounts = useFinancialAccounts({
    enabled: access.readAccounts,
    focusAccountId: canOpenStatement && state.tab === "ext" ? state.accountId : null,
  });
  // B-LEG-M04-10 — `?filtro=titulo:<UUID>` (o recebimento da quitação do pátio): a lista da aba lê também esse título.
  const focusTitleId = focusedTitleId(state);
  // B-LEG-M12-08bc — o filtro de classificação vai ao servidor; histórico bancário e endereço inválido não filtram nada.
  const filterKind = classificationKind(state.classification);
  const filterId = state.classification?.id;
  const titleFilters = {
    costCenterId: filterKind === "costCenter" ? filterId : undefined,
    originCategoryId: filterKind === "origin" ? filterId : undefined,
    withoutCostCenter: state.withoutCostCenter,
  };
  const titleFilterActive = Boolean(titleFilters.costCenterId || titleFilters.originCategoryId || titleFilters.withoutCostCenter || (state.fleet && state.tab === "pag"));
  const receivables = useFinancialTitles("receivable", {
    enabled: readReceivables, screenPath: FINANCE_TITLE_SCREENS.receivable.path,
    focusTitleId: state.tab === "rec" ? focusTitleId : null, filters: titleFilters,
  });
  const payables = useFinancialTitles("payable", {
    enabled: readPayables, screenPath: FINANCE_TITLE_SCREENS.payable.path,
    focusTitleId: state.tab === "pag" ? focusTitleId : null, filters: state.fleet ? { ...titleFilters, sourceGroup: "fleet" as const } : titleFilters,
  });
  // Lista carregando não é recusa: a tela mostra a carga. Quem espera a resposta para liberar a baixa é o `batchAccess`.
  readReceivables = readReceivables && !receivables.directionForbidden;
  readPayables = readPayables && !payables.directionForbidden;
  access.readReceivables = readReceivables;
  access.readPayables = readPayables;
  access.readTitles = readReceivables || readPayables;
  const receivablesContext = receivables.context;
  const payablesContext = payables.context;
  const findTitles = useCallback(async (search: string) => {
    const [income, expenses] = await Promise.all([
      readReceivables ? listFinancialTitlesFromApi(receivablesContext, { direction: "receivable", search, limit: 4 }) : null,
      readPayables ? listFinancialTitlesFromApi(payablesContext, { direction: "payable", search, limit: 4 }) : null,
    ]);
    return [...(income?.items ?? []), ...(expenses?.items ?? [])].map((title) => ({
      id: title.id,
      label: [title.document, title.partyName].filter(Boolean).join(" · ") || "Título",
      open: () => navigate({ search: financeStateSearch({
        tab: title.direction === "receivable" ? "rec" : "pag", accountId: null, target: `titulo:${title.id}`,
      }) }, { state: { openTitleFromSearch: true } }),
    }));
  }, [navigate, payablesContext, readPayables, readReceivables, receivablesContext]);
  usePaletteSource(!screenAccessLoading && access.readTitles && receivablesContext.tenantId ? findTitles : null);
  const selectedTitleFromSearch = location.state?.openTitleFromSearch === true ? location.key : undefined;
  const focusedTitleLoading = state.tab === "pag" ? payables.loading : receivables.loading;
  useEffect(() => {
    if (!selectedTitleFromSearch || !focusTitleId || focusedTitleLoading) return;
    document.querySelector?.(`[data-row-key="${focusTitleId}"]`)?.scrollIntoView?.({ block: "center" });
  }, [focusTitleId, focusedTitleLoading, selectedTitleFromSearch]);
  const batchAccess = {
    permissions,
    directionForbidden: {
      receivable: receivables.loading || receivables.directionForbidden,
      payable: payables.loading || payables.directionForbidden,
    },
  };
  const canOpenSettlementBatch = BATCH_SIDES.some((side) => canOpenBatch(batchAccess, side));
  const canCreatePayable = canAccessPayables && (can("financial_titles:create") || can("financial_payables:create"));
  // A escrita segue a chave geral ou a do lado do título (a mesma regra da rota); quem decide é o servidor.
  const canClassify = (direction: FinancialTitle["direction"]) =>
    can("financial_titles:update") || can(direction === "receivable" ? "financial_receivables:update" : "financial_payables:update");
  const classificationOptions = useTitleClassificationOptions(
    receivables.context,
    canClassify("receivable") || canClassify("payable") || canCreatePayable || filterKind === "costCenter" || filterKind === "origin",
  );
  const historyCategories = useFinancialCategories({ enabled: can("financial_entries:create") && can("financial_categories:read") });
  const viewState = state;
  // Espere as permissões efetivas para não iniciar uma consulta com um recorte provisório.
  const hasRequestedAccount = state.tab !== "ext" || state.accountId === null || accounts.items.some((account) => account.id === state.accountId);
  const accountScopedReady = !screenAccessLoading && hasRequestedAccount;
  const filters = useMemo(() => entriesFiltersFor(viewState), [viewState]);
  const focusEntryId = canOpenStatement ? focusedStatementEntryId(state, location.search) : null;
  const entries = useFinancialEntries(filters, {
    enabled: access.readEntries && accountScopedReady && (viewState.tab !== "ext" || canOpenStatement),
    focusId: focusEntryId,
  });
  const entryFocus = !entries.loading && focusEntryId && entries.focus?.id === focusEntryId ? entries.focus : null;
  const { policy, refresh: refreshPolicy } = useReconciliationPolicy({ enabled: readReconciliation });

  const accountKey = [...new Set(accounts.items.filter((account) => account.active || account.id === state.accountId || (canOpenStatement && state.tab === "ext")).map((account) => account.id))].join(",");
  const accountQueries = useMemo(() => {
    const queries: Record<string, EntriesAggregateQuery> = {};
    for (const id of accountKey ? accountKey.split(",") : []) queries[AGGREGATE_KEYS.account(id)] = { groupBy: "none", reconciled: false, accountId: id };
    return queries;
  }, [accountKey]);
  const situationAggregates = useEntriesAggregate(SITUATION_QUERIES, { enabled: readReconciliation });
  const accountAggregates = useEntriesAggregate(accountQueries, { enabled: readReconciliation });
  const focusedQueries = useMemo((): Readonly<Record<string, EntriesAggregateQuery>> => {
    if (!viewState.accountId || viewState.tab !== "ext" || !canOpenStatement) return {};
    const accountId = viewState.accountId;
    const range = sixMonthRange();
    return {
      [AGGREGATE_KEYS.accountMonths(accountId)]: { groupBy: "month", accountId, from: range.from, to: range.to },
      ...(readReconciliation ? {
        [AGGREGATE_KEYS.accountReconciled(accountId)]: { groupBy: "none", reconciled: true, accountId },
        [AGGREGATE_KEYS.accountValue(accountId)]: { groupBy: "none", reconciled: true, divergenceType: "value", accountId },
        [AGGREGATE_KEYS.accountDate(accountId)]: { groupBy: "none", reconciled: true, divergenceType: "date", accountId },
      } as const : {}),
    };
  }, [viewState.accountId, viewState.tab, canOpenStatement, readReconciliation]);
  const focusedAggregates = useEntriesAggregate(focusedQueries, { enabled: canOpenStatement && accountScopedReady });
  const routineQueries = useMemo(() => {
    const accountId = viewState.accountId;
    const account = accountId ? { accountId } : {};
    const days = fourteenDayRange();
    const queries: Record<string, EntriesAggregateQuery> = {
      [AGGREGATE_KEYS.routineDays(accountId)]: { groupBy: "day", from: days.from, to: days.to, ...account },
      [AGGREGATE_KEYS.routineDaysPending(accountId)]: { groupBy: "day", from: days.from, to: days.to, reconciled: false, ...account },
    };
    for (const key of ["0-2", "3-7", "8-15", "16+"] as const satisfies readonly PendingAgeKey[]) {
      const range = pendingAgeRange(key);
      queries[AGGREGATE_KEYS.routineAge(key, accountId)] = { groupBy: "none", reconciled: false, ...range, ...account };
    }
    return queries;
  }, [viewState.accountId]);
  const routineAggregates = useEntriesAggregate(routineQueries, { enabled: readReconciliation && accountScopedReady });

  // O extrato também permite consultar contas desativadas.
  const inactiveKey = canOpenStatement && state.tab === "ext" ? accounts.items.filter((account) => !account.active).map((account) => account.id).join(",") : "";
  const accountsContext = accounts.context;
  const [inactiveReading, setInactiveReading] = useState<{
    readonly context: typeof accountsContext;
    readonly key: string;
    readonly balances: Readonly<Record<string, FinancialAccountBalance | null>>;
  } | null>(null);
  useEffect(() => {
    if (!inactiveKey) return;
    let current = true;
    void Promise.all(inactiveKey.split(",").map(async (id) => [id, await getFinancialAccountBalance(accountsContext, id)] as const)).then((pairs) => {
      if (current) setInactiveReading({ context: accountsContext, key: inactiveKey, balances: Object.fromEntries(pairs) });
    });
    return () => {
      current = false;
    };
  }, [inactiveKey, accountsContext]);
  const inactiveBalances = inactiveReading?.context === accountsContext && inactiveReading.key === inactiveKey ? inactiveReading.balances : {};

  const summaryView = useLastGood(summary.data, !summary.loading && summary.data.source !== "fallback");
  const receivablesView = useLastGood(receivables.items, !receivables.loading && receivables.source !== "fallback", receivables.filterKey);
  const payablesView = useLastGood(payables.items, !payables.loading && payables.source !== "fallback", payables.filterKey);

  const actions = useFinanceActions(accounts.context);
  const [payTitle, setPayTitle] = useState<FinancialTitle | null>(null);
  const paymentActions = useFinanceActions(payTitle?.direction === "payable" ? payables.context : receivables.context);
  const [payInitialAccountId, setPayInitialAccountId] = useState<string | null>(null);
  const [reconcileOp, setReconcileOp] = useState<{ readonly entry: FinancialEntry; readonly done: (() => void) | null; readonly inline: boolean } | null>(null);
  const [newAccountOpen, setNewAccountOpen] = useState(false);
  const [newPayableOpen, setNewPayableOpen] = useState(false);
  const [newPayableNotice, setNewPayableNotice] = useState(false);
  const [newEntryOpen, setNewEntryOpen] = useState(false);
  const [entryBusyId, setEntryBusyId] = useState<string | null>(null);
  const [entryMessage, setEntryMessage] = useState<FinanceiroEntryMessage | null>(null);
  const [editTitle, setEditTitle] = useState<FinancialTitle | null>(null);

  const [batchOpen, setBatchOpen] = useState(false);
  const cashBoard = useFinanceCashBoard(accounts.context, canAccessYardCash(permissions));

  const refreshSummary = summary.refresh;
  const refreshAccounts = accounts.refresh;
  const refreshCash = cashBoard.refresh;
  const refreshReceivables = receivables.refresh;
  const refreshPayables = payables.refresh;
  const refreshEntries = entries.refresh;
  const refreshSituationAggregates = situationAggregates.refresh;
  const refreshAccountAggregates = accountAggregates.refresh;
  const refreshFocusedAggregates = focusedAggregates.refresh;
  const refreshRoutineAggregates = routineAggregates.refresh;
  const refreshAggregates = useCallback(
    async (background = false) => {
      await Promise.all([refreshSituationAggregates(background), refreshAccountAggregates(background), refreshFocusedAggregates(background), refreshRoutineAggregates(background)]);
    },
    [refreshSituationAggregates, refreshAccountAggregates, refreshFocusedAggregates, refreshRoutineAggregates],
  );
  const refreshAll = useCallback(
    async (background = false) => {
      await Promise.all([
        refreshSummary(background),
        refreshAccounts(background),
        refreshReceivables(background),
        refreshPayables(background),
        refreshEntries(background),
        refreshAggregates(background),
        refreshPolicy(),
        refreshCash(),
      ]);
    },
    [refreshSummary, refreshAccounts, refreshReceivables, refreshPayables, refreshEntries, refreshAggregates, refreshPolicy, refreshCash],
  );
  useAutoRefresh(refreshAll, { enabled: access.readEntries });

  const onState = (next: FinanceState) => {
    setNewPayableNotice(false);
    navigate({ search: financeStateSearch(next) });
  };

  /** Conta a pagar gravada com certeza: a aba A pagar abre sem filtro e o aviso confirma. Envio incerto não passa aqui. */
  function newPayableCreated() {
    if (readPayables) onState({ tab: "pag", accountId: null, target: null });
    setNewPayableNotice(true);
    void Promise.all([refreshPayables(true), refreshSummary(true)]);
  }

  async function unreconcile(entry: FinancialEntry) {
    if (!access.reconcile || !policy.canUnreconcile) return;
    setEntryBusyId(entry.id);
    setEntryMessage(null);
    try {
      entries.replaceItem(await actions.reconcile(entry.id, reconcilePayloadFor(entry, { reconciled: false, divergence: "none", ref: "" })));
      void Promise.all([refreshEntries(true), refreshAggregates(true)]);
    } catch (error) {
      setEntryMessage({ entryId: entry.id, text: financeErrorMessage(error) });
      if (financeErrorReason(error) === "reconciliation_stale") {
        try {
          entries.replaceItem(await actions.rereadEntry(entry.id));
        } catch {
          // a mensagem já pede para recarregar
        }
      }
    } finally {
      setEntryBusyId(null);
    }
  }

  async function reverseOne(entry: FinancialEntry, reason?: string) {
    setEntryBusyId(entry.id);
    setEntryMessage(null);
    try {
      // O estorno GERA o contra-lançamento em vez de editar o original: recarrega o extrato + agregados.
      await actions.reverseEntry(entry.id, reason);
      void Promise.all([refreshEntries(true), refreshAggregates(true)]);
    } catch (error) {
      setEntryMessage(undoFailure(entry.id, "reverse", error));
    } finally {
      setEntryBusyId(null);
    }
  }

  async function deleteOneEntry(entry: FinancialEntry, reason?: string) {
    setEntryBusyId(entry.id);
    setEntryMessage(null);
    try {
      await actions.deleteEntry(entry.id, reason);
      void Promise.all([refreshEntries(true), refreshAggregates(true)]);
    } catch (error) {
      setEntryMessage(undoFailure(entry.id, "delete", error));
    } finally {
      setEntryBusyId(null);
    }
  }

  async function deleteOneTitle(title: FinancialTitle) {
    try {
      await actions.deleteTitle(title.id);
      setEditTitle((current) => (current?.id === title.id ? null : current));
      void Promise.all([refreshReceivables(true), refreshPayables(true), refreshSummary(true)]);
    } catch (error) {
      setEntryMessage({ entryId: `title:${title.id}`, text: financeErrorMessage(error) });
    }
  }

  // Só a última edição pedida abre: a resposta atrasada de outro título não troca o formulário nem apaga o digitado.
  const editRequest = useRef(0);
  // A lista não traz a descrição: o formulário abre com o título relido, nunca com campo vazio que o servidor tem preenchido.
  async function openTitleEditor(title: FinancialTitle) {
    const mine = ++editRequest.current;
    setEntryMessage(null);
    try {
      const fresh = await actions.rereadTitle(title.id);
      if (mine === editRequest.current) setEditTitle(fresh);
    } catch (error) {
      if (mine !== editRequest.current) return;
      setEntryMessage({ entryId: `title:${title.id}`, text: financeErrorMessage(error) });
    }
  }

  const closeEditTitle = () => {
    ++editRequest.current;
    setEditTitle(null);
  };
  const editTitleForm = editTitle ? (
    <EditTitleForm
      key={editTitle.id}
      title={editTitle}
      accounts={accounts.items}
      updateTitle={actions.updateTitle}
      onDone={() => {
        setEditTitle(null);
        // O título atualizado continua na mesma lista (direction é imutável): recarrega receber + pagar + resumo.
        void Promise.all([refreshReceivables(true), refreshPayables(true), refreshSummary(true)]);
      }}
      onClose={closeEditTitle}
    />
  ) : null;

  const summaryFailed = !summary.loading && summary.data.source === "fallback" && !summaryView.stale;
  const accountsFailed = access.readAccounts && !accounts.loading && accounts.source === "fallback";
  const stale = summaryView.stale || receivablesView.stale || payablesView.stale || accounts.stale || entries.stale;

  const closePay = () => {
    setPayTitle(null);
    setPayInitialAccountId(null);
  };
  const payForm = payTitle ? (
    <BaixaForm
      key={payTitle.id}
      title={payTitle}
      accounts={accounts.items}
      initialAccountId={payInitialAccountId}
      canUnlinkCheque={access.unlinkCheque}
      canCancelCheque={access.cancelCheque}
      actions={paymentActions}
      history={historyCategories}
      accountsLoading={accounts.loading}
      classificationsPath={canAccessFinancialClassifications(permissions) ? "/cadastros/classificacoes-financeiras" : null}
      onDone={() => void refreshAll(true)}
      onClose={closePay}
    />
  ) : null;

  const reconcileEntry = reconcileOp?.entry ?? null;
  const reconcileDone = reconcileOp?.done ?? null;
  const reconcileForm = access.reconcile && reconcileEntry ? (
    <ConciliarForm
      key={reconcileEntry.id}
      entry={reconcileEntry}
      actions={actions}
      onDone={(updated) => {
        entries.replaceItem(updated);
        // R-C: resposta atrasada de uma linha nunca fecha nem avança o formulário de outra.
        setReconcileOp((current) => (current?.entry.id === updated.id ? null : current));
        reconcileDone?.();
        void Promise.all([refreshEntries(true), refreshAggregates(true)]);
      }}
      onReread={(fresh) => entries.replaceItem(fresh)}
      onClose={() => setReconcileOp(null)}
    />
  ) : null;
  const reconcileInline = Boolean(reconcileOp?.inline);

  const classificationChips: { key: string; label: string; clearLabel: string; onClear: () => void }[] = [];
  let classificationNotice: string | null = null;
  const clearClassification = () => onState({ ...viewState, classification: null });
  if (filterKind) {
    const list = filterKind === "costCenter" ? classificationOptions.costCenters : classificationOptions.origins;
    const name = list.find((item) => item.id === filterId)?.name;
    const label =
      filterKind === "costCenter"
        ? name ? `Centro de custo: ${name}` : "Centro de custo selecionado"
        : filterKind === "origin"
          ? name ? `Origem: ${name}` : "Origem selecionada"
          : filterKind === "history" ? "Histórico bancário" : "Endereço não reconhecido";
    if (filterKind === "history") classificationNotice = "Filtro por histórico bancário indisponível. A lista não está filtrada por ele.";
    if (filterKind === "invalid") classificationNotice = "O filtro deste endereço não é válido. A lista não está filtrada por ele.";
    classificationChips.push({ key: "classification", label, clearLabel: `Remover o filtro ${label}`, onClear: clearClassification });
  }
  if (state.withoutCostCenter) {
    classificationChips.push({ key: "sem-centro", label: "Sem centro de custo", clearLabel: "Remover o filtro Sem centro de custo", onClear: () => onState({ ...viewState, withoutCostCenter: false }) });
  }
  if (state.fleet && state.tab === "pag") {
    classificationChips.push({ key: "frota", label: "Contas da Frota", clearLabel: "Remover o filtro Contas da Frota", onClear: () => onState({ ...viewState, fleet: false }) });
  }
  const classificationPanel = (title: FinancialTitle) => (
    <>
      <TitleHistory key={`historico:${title.id}`} title={title} context={title.direction === "payable" ? payables.context : receivables.context} message={entryMessage?.entryId === `title:${title.id}` ? entryMessage.text : null} />
      {canClassify(title.direction) ? (
        <TitleClassification
          key={title.id}
          title={title}
          context={title.direction === "payable" ? payables.context : receivables.context}
          options={classificationOptions}
          onSaved={() => void Promise.all([refreshReceivables(true), refreshPayables(true)])}
        />
      ) : null}
    </>
  );

  const openCash = (yardId?: string) => navigate(yardId ? `${YARD_CASH_PATH}?patio=${encodeURIComponent(yardId)}` : YARD_CASH_PATH);
  const moneyReports = !holdsMoneyReportsOnlyForAccounts(session?.user.backendRoles);
  const shortcutLinks: FinanceShortcutLink[] = [
    ...(can("expense_report:read") ? [{ to: "/finance?aba=gastos-de-campo", label: "Gastos de campo" }] : []),
    ...(access.readEntries && canReadTitle("receivable") ? [{ to: "/finance?aba=recebidos", label: "Recebidos" }] : []),
    ...(access.readEntries && canReadTitle("payable") ? [{ to: "/finance?aba=pagos", label: "Pagos" }] : []),
    ...(canOpenFinanceSubscreen(permissions, "accounts") ? [{ to: "/finance?aba=contas", label: "Contas" }] : []),
    ...(canOpenFleetCards(permissions) ? [{ to: "/finance?aba=cartoes-da-frota", label: "Cartões da frota" }] : []),
    ...(moneyReports && PROJECTED_CASH_FLOW_PERMISSIONS.every((permission) => can(permission)) ? [{ to: "/finance?aba=projecao", label: "Fluxo projetado" }] : []),
    ...(moneyReports && FINANCIAL_RESULT_PERMISSIONS.every((permission) => can(permission)) ? [{ to: "/finance?aba=resultado", label: "Resultado" }] : []),
    ...(canOpenFinanceSubscreen(permissions, "archive") ? [{ to: "/finance?aba=arquivo", label: "Financeiro antigo" }] : []),
  ];
  const showNewPayable = canCreatePayable && access.readAccounts;
  const showShortcuts = showNewPayable || canOpenSettlementBatch || cashBoard.enabled || shortcutLinks.length > 0;
  const atalhos = showShortcuts ? <FinanceiroAtalhos board={cashBoard} onCash={openCash} links={shortcutLinks} onNewPayable={showNewPayable ? () => { setNewPayableNotice(false); setNewPayableOpen(true); } : undefined} onBatch={canOpenSettlementBatch ? () => setBatchOpen(true) : undefined} /> : null;
  // B-LEG-M13-01 (01c) — o atalho do relatório só existe nas abas de títulos que o perfil lê.
  const reportTab = viewState.tab === "rec" && access.readReceivables ? ("rec" as const) : viewState.tab === "pag" && access.readPayables ? ("pag" as const) : null;

  const model: FinanceiroViewModel = {
    shortcuts: atalhos,
    classificationChips,
    classificationNotice,
    titleFilterActive,
    classificationPanel,
    state: viewState,
    titleSearchSelection: selectedTitleFromSearch,
    onState,
    summary: summaryView.value,
    summaryAllowed,
    summaryLoading: summary.loading && !summaryView.stale,
    accounts: { items: accounts.items, loading: accounts.loading, failed: accountsFailed, total: accounts.pagination.total },
    focusedAggregatesLoading: focusedAggregates.loading,
    routineAggregatesLoading: routineAggregates.loading,
    balances: { ...accounts.balances, ...inactiveBalances },
    receivables: {
      items: receivablesView.value,
      loading: receivables.loading && !receivablesView.stale,
      // A leitura pontual do título indicado que falha é ERRO da aba, mesmo com dado bom antigo (nunca "nada para este filtro").
      failed: !receivables.loading && ((receivables.source === "fallback" && !receivablesView.stale) || receivables.focusFailed),
      total: receivables.total,
      hasMore: receivables.hasMore,
      loadingMore: receivables.loadingMore,
      loadMore: receivables.loadMore,
    },
    payables: {
      items: payablesView.value,
      loading: payables.loading && !payablesView.stale,
      failed: !payables.loading && ((payables.source === "fallback" && !payablesView.stale) || payables.focusFailed),
      total: payables.total,
      hasMore: payables.hasMore,
      loadingMore: payables.loadingMore,
      loadMore: payables.loadMore,
    },
    entries: { items: entries.items, loading: entries.loading, failed: !entries.loading && entries.source === "fallback", total: entries.pagination.total },
    focusedEntryId: entryFocus?.status === "found" ? entryFocus.id : null,
    aggregates: { ...situationAggregates.data, ...accountAggregates.data, ...focusedAggregates.data, ...routineAggregates.data },
    policy,
    access,
    failed: summaryFailed || accountsFailed,
    stale,
    lastUpdatedAt: accounts.lastUpdatedAt ?? entries.lastUpdatedAt,
    entryBusyId,
    entryMessage,
    onRetry: () => void refreshAll(false),
    onNewAccount: () => setNewAccountOpen(true),
    onNewEntry: () => setNewEntryOpen(true),
    onExpenses: canOpenExpenses ? () => setExpensesOpen(true) : undefined,
    report: reportTab && canAccessMoneyReports(permissions) && navigation && !navigation.navigationLoading
      && canAccessGovernedMenuPath(navigation.reportSession.menu, FINANCIAL_REPORT_LINK_ROUTE)
      ? {
          link: (search, recorte) => financialReportLink({
            tab: reportTab, target: viewState.target ?? recorte ?? null, search, ...titleFilters,
            fleet: state.fleet, today: saoPauloDay(new Date().toISOString())!,
          }),
          open: (href) => navigate(href),
        }
      : undefined,
    onPay: (title, initialAccountId) => {
      setPayTitle(title);
      setPayInitialAccountId(initialAccountId ?? null);
    },
    payPanel: payTitle && payInitialAccountId ? { titleId: payTitle.id, node: payForm } : null,
    onReconcile: (entry, onDone, inline = false) => setReconcileOp({ entry, done: onDone ?? null, inline }),
    onCloseReconcile: () => setReconcileOp(null),
    reconcilePanel: reconcileEntry && reconcileInline ? { entryId: reconcileEntry.id, node: reconcileForm } : null,
    onUnreconcile: (entry) => void unreconcile(entry),
    onReverse: (entry, reason) => void reverseOne(entry, reason),
    onDeleteEntry: (entry, reason) => void deleteOneEntry(entry, reason),
    onUpdateTitle: (title) => void openTitleEditor(title),
    onDeleteTitle: (title) => void deleteOneTitle(title),
    editTitlePanel: editTitle ? { titleId: editTitle.id, node: editTitleForm } : null,
  };

  const receivable = payTitle?.direction !== "payable";
  return (
    <>
      {entryFocus?.status === "missing" ? (
        <div role="status">
          <Alert tone="warning" title="Lançamento da quitação não encontrado neste extrato">
            Os demais lançamentos da conta continuam disponíveis para o dia selecionado.
          </Alert>
        </div>
      ) : entryFocus?.status === "failed" ? (
        <div role="alert">
          <Alert tone="warning" title="Não foi possível localizar o lançamento da quitação">
            <button type="button" className="ui-button ui-button--secondary ui-button--sm" onClick={() => void refreshEntries()}>Tentar novamente</button>
          </Alert>
        </div>
      ) : null}
      {newPayableNotice ? (
        <div role="status">
          <Alert title="Conta a pagar lançada">{readPayables ? "Ela está na lista A pagar, pelo vencimento." : "O lançamento foi gravado."}</Alert>
        </div>
      ) : null}
      <FinanceiroViewA {...model} readStatement={readStatement} readReconciliation={readReconciliation} />

      {batchOpen ? (
        <BaixaAgrupadaModal
          key={JSON.stringify([accounts.context.tenantId, session?.user.id])}
          context={accounts.context}
          accounts={accounts.items}
          history={historyCategories}
          access={batchAccess}
          lists={{ receivable: receivables, payable: payables }}
          listsFiltered={titleFilterActive || Boolean(state.fleet)}
          cashBoard={cashBoard}
          onCash={openCash}
          reverseEntry={actions.reverseEntry}
          onChanged={() => void refreshAll(true)}
          onClose={() => setBatchOpen(false)}
        />
      ) : null}

      {canOpenExpenses && (expensesOpen || openLinkedExpense) ? (
        <ExpenseManagementModal key={`${accounts.context.tenantId}|${linkedReport}|${linkedExpense}`} context={accounts.context}
          item={openLinkedExpense && linkedReport && linkedExpense ? { reportId: linkedReport, id: linkedExpense } : undefined}
          onClose={() => {
            setExpensesOpen(false);
            if (openLinkedExpense) {
              expenseParams.delete("expenseReport");
              expenseParams.delete("expenseItem");
              navigate({ search: expenseParams.toString() }, { replace: true });
            }
          }} />
      ) : null}
      {payTitle && !payInitialAccountId ? (
        <Modal title={receivable ? "Registrar recebimento" : "Registrar pagamento"} size="lg" open onClose={closePay}>
          {payForm}
        </Modal>
      ) : null}

      {reconcileEntry && !reconcileInline ? (
        <Modal title="Conciliar com o extrato do banco" open onClose={() => setReconcileOp(null)}>
          {reconcileForm}
        </Modal>
      ) : null}

      {newPayableOpen ? (
        <NovoTituloModal
          key={JSON.stringify([accounts.context.tenantId, session?.user.id])}
          context={payables.context}
          personId={session?.user.id}
          accounts={accounts.items}
          options={classificationOptions}
          history={historyCategories.items}
          access={{ readSuppliers: can("suppliers:read") || can("financial_titles:create"), createSuppliers: can("suppliers:read") && can("suppliers:create"), manageWorkshop: can("suppliers:workshop"), readYards: can("yard:read") || can("financial_titles:create") }}
          onCreated={newPayableCreated}
          onUncertain={() => void Promise.all([refreshPayables(true), refreshSummary(true)])}
          onClose={() => setNewPayableOpen(false)}
        />
      ) : null}

      {newEntryOpen ? (
        <LancamentoAvulsoForm
          accounts={accounts.items}
          history={historyCategories}
          onCreate={actions.createEntry}
          onCreated={() => {
            setNewEntryOpen(false);
            void Promise.all([refreshEntries(true), refreshAggregates(true), refreshAccounts(true), refreshSummary(true)]);
          }}
          onUncertain={() => {
            // B-GRV-AVULSO-REENVIO: pode haver um lançamento gravado que a lista ainda não mostra; relê tudo, SEM fechar.
            void Promise.all([refreshEntries(true), refreshAggregates(true), refreshAccounts(true), refreshSummary(true)]);
          }}
          onClose={() => setNewEntryOpen(false)}
        />
      ) : null}

      {newAccountOpen ? (
        <NovaContaModal
          onClose={() => setNewAccountOpen(false)}
          onCreate={actions.createAccount}
          onCreated={() => {
            setNewAccountOpen(false);
            void Promise.all([refreshAccounts(true), refreshSummary(true), refreshAggregates(true)]);
          }}
        />
      ) : null}
    </>
  );
}

export default FinanceiroPage;
