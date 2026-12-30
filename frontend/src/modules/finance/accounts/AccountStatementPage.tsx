import { ArrowDownRight, ArrowUpRight, ExternalLink, ListChecks, Plus, Printer, Receipt, Scale, SlidersHorizontal } from "lucide-react";
import { ApiError } from "../../../services/api/client";
import { useCallback, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { DetailProp, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useFinancialCategories } from "../classifications/useFinancialCategories";
import { reconciliationPill } from "../entries/components/EntryDetail";
import { LancamentoAvulsoForm } from "../entries/components/LancamentoAvulsoForm";
import { paymentMethodLabel, useFinanceActions } from "../entries/useFinanceActions";
import { useFinanceStatementAccess } from "../pages/financeiro.access";
import { accountDayHref } from "../pages/financeiro.state";
import { FilterChips, type FilterChipItem } from "../pages/views/FinanceiroViewA";
import { canOpenFinanceSubscreen, FINANCE_TITLE_SCREENS, hasFinanceTitleScreen } from "../screen-access";
import { SETTLEMENT_METHODS } from "../settlements/SettlementsPage";
import { settlementPeriods } from "../settlements/settlement-periods";
import { formatBRL } from "../titles/financial-titles.adapter";
import { useLastPage } from "../useLastPage";
import { useServerRead } from "../useServerRead";
import { PeriodFields, periodProblem } from "../yard-stamps/YardStampsFilters";
import { EmptyRows, LoadFailed, LoadingRows } from "../yard-stamps/YardStampsParts";
import { AccountStatementPrintPortal, type StatementDocument } from "./AccountStatementPrint";
import { getAccountStatement, getWholeStatement, StatementChangedError, type StatementFilters, type StatementRow } from "./account-statement.service";
import { entryText } from "./account-statement.text";
import { useFinancialAccounts } from "./useFinancialAccounts";

// B-LEG-M04-07 (07d) — Extrato da conta (`/finance?aba=extrato&conta=<id>`): cada lançamento com o saldo depois dele, em
// qualquer período, com impressão. Tela-modelo: `settlements/SettlementsPage.tsx`. Nada é somado aqui: linha, totais e
// saldo são do servidor. Conciliar, desfazer e estornar continuam no extrato do Financeiro, aonde o detalhe leva.

const SUBTITLE = "Cada entrada e saída da conta, com o saldo depois de cada lançamento.";
const day = (iso: string) => (saoPauloDay(iso) ?? "").split("-").reverse().join("/") || "—";
const civil = (value: string) => value.split("-").reverse().join("/");

export function AccountStatementPage() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const { search } = useLocation();
  const accountId = new URLSearchParams(search).get("conta")?.trim() || null;
  const accounts = useFinancialAccounts({ enabled: can("financial_accounts:read"), focusAccountId: accountId });
  if (!can("financial_entries:read")) return <Forbidden />;
  // Trocar de organização ou de conta recomeça a tela: filtro, linha aberta e saldo não passam de uma para a outra.
  return <StatementContent key={`${accounts.context.tenantId}|${session?.user.id}|${accountId}`} accountId={accountId} accounts={accounts} />;
}

function AccountsLink() {
  const { permissions } = usePermissions();
  if (!canOpenFinanceSubscreen(permissions, "accounts")) return null;
  return (
    <Link className="pat-btn" to="/finance?aba=contas">
      <Scale size={15} aria-hidden="true" />
      Ver contas
    </Link>
  );
}

function Forbidden() {
  return (
    <div className="sem-patio">
      <PageHeader kicker="FINANCEIRO" title="Extrato da conta" subtitle={SUBTITLE} actions={<AccountsLink />} />
      <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui o extrato desta organização. Fale com o administrador." />
    </div>
  );
}

function StatementContent({ accountId, accounts }: { readonly accountId: string | null; readonly accounts: ReturnType<typeof useFinancialAccounts> }) {
  const { can } = usePermissions();
  const { activeContext } = useTenantContext();
  const navigate = useNavigate();
  const context = accounts.context;
  const actions = useFinanceActions(context);
  const history = useFinancialCategories({ enabled: can("financial_entries:create") && can("financial_categories:read") });
  const [periods] = useState(() => settlementPeriods());
  const [filters, setFilters] = useState<StatementFilters>(() => ({ from: periods[2].from, to: periods[2].to }));
  const [page, setPage] = useState<{ size: number; offset: number; snapshot?: string }>({ size: 20, offset: 0 });
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [printing, setPrinting] = useState<"idle" | "loading" | "failed" | "changed" | "limit">("idle");
  const [document, setDocument] = useState<StatementDocument | null>(null);

  const problem = periodProblem({ from: filters.from ?? "", to: filters.to ?? "" });
  const enabled = accountId !== null && problem === null;
  const period = { from: filters.from, to: filters.to };
  const list = useServerRead(JSON.stringify([filters, page]), async () => {
    try {
      return await getAccountStatement(context, accountId!, filters, { limit: page.size, offset: page.offset, snapshot: page.snapshot });
    } catch (error) {
      if (error instanceof ApiError && error.reason === "statement_snapshot_changed") return "changed" as const;
      throw error;
    }
  }, enabled);
  const visibleStatement = list.data === "changed" ? null : list.data;
  // Os indicadores são do período inteiro: não mudam quando a lista é filtrada por eles.
  const totals = useServerRead(
    JSON.stringify(period),
    async () => {
      const [all, pending] = await Promise.all([
        getAccountStatement(context, accountId!, period, { limit: 1, offset: 0 }),
        getAccountStatement(context, accountId!, { ...period, reconciled: false }, { limit: 1, offset: 0 }),
      ]);
      return { all, pending: pending.total };
    },
    enabled,
  );
  const pastEnd = useLastPage(page, visibleStatement?.total, setPage);
  const refreshAll = async () => {
    await Promise.all([list.refresh(), totals.refresh()]);
  };
  useAutoRefresh(refreshAll);
  const printed = useCallback(() => setDocument(null), []);

  if (list.status === "forbidden") return <Forbidden />;

  const filter = (next: StatementFilters) => {
    setFilters((current) => ({ ...current, ...next }));
    setPage((current) => ({ size: current.size, offset: 0 }));
    setOpen(null);
    setPrinting("idle");
  };
  const named = periods.find((item) => item.from === filters.from && item.to === filters.to);
  const periodText = named?.label ?? ([filters.from && `de ${civil(filters.from)}`, filters.to && `até ${civil(filters.to)}`].filter(Boolean).join(" ") || "Todo o período");

  const chips: FilterChipItem[] = [];
  if (filters.from || filters.to) chips.push({ key: "periodo", label: periodText, clearLabel: "Limpar o período", onClear: () => filter({ from: undefined, to: undefined }) });
  if (filters.direction) chips.push({ key: "direcao", label: filters.direction === "in" ? "Entradas" : "Saídas", clearLabel: "Mostrar entradas e saídas", onClear: () => filter({ direction: undefined }) });
  if (filters.reconciled === false) chips.push({ key: "conciliar", label: "A conciliar", clearLabel: "Mostrar também os conciliados", onClear: () => filter({ reconciled: undefined }) });
  if (filters.paymentMethod) chips.push({ key: "meio", label: paymentMethodLabel(filters.paymentMethod), clearLabel: "Limpar o meio de pagamento", onClear: () => filter({ paymentMethod: undefined }) });

  async function print() {
    if (!accountId || printing === "loading") return;
    setPrinting("loading");
    try {
      const statement = await getWholeStatement(context, accountId, filters);
      const scope = [
        named ? `${named.label} (${civil(named.from)} a ${civil(named.to)})` : periodText,
        ...chips.filter((chip) => chip.key !== "periodo").map((chip) => chip.label),
      ].join(" · ");
      setDocument({ organizationName: activeContext?.tenantName ?? "", statement, scope });
      setPrinting("idle");
    } catch (error) {
      if (error instanceof ApiError && error.reason === "statement_print_limit") {
        setPrinting("limit");
      } else {
        setPrinting(error instanceof StatementChangedError ? "changed" : "failed");
      }
    }
  }

  const data = enabled ? visibleStatement : null;
  const summary = totals.data?.all ?? null;
  const waiting = totals.status === "loading" ? "…" : "Indisponível";
  const partial = summary?.consolidated === false;
  const money = (value: number | null | undefined) => (typeof value === "number" ? formatBRL(value) : partial ? "Parcial" : waiting);
  const account = accounts.items.find((item) => item.id === accountId);
  const accountName = data?.account.name ?? account?.name ?? null;
  const pending = totals.data ? totals.data.pending.toLocaleString("pt-BR") : waiting;

  const columns: readonly DenseColumn<StatementRow>[] = [
    { key: "day", header: "Data", width: "12%", tabular: true, render: ({ entry }) => day(entry.occurredAt) },
    { key: "text", header: "Lançamento", render: ({ entry }) => entryText(entry) },
    { key: "method", header: "Meio", width: "14%", render: ({ entry }) => paymentMethodLabel(entry.paymentMethod) },
    { key: "status", header: "Conciliação", width: "17%", render: ({ entry }) => reconciliationPill(entry) },
    {
      key: "amount",
      header: "Valor",
      width: "15%",
      align: "right",
      tabular: true,
      render: ({ entry }) => <span className={entry.direction === "in" ? "financeiro-bc__in" : "financeiro-bc__out"}>{`${entry.direction === "in" ? "+" : "−"} ${formatBRL(entry.amount)}`}</span>,
    },
    { key: "balance", header: "Saldo", width: "15%", align: "right", tabular: true, render: ({ balanceAfter }) => <b>{balanceAfter === null ? "—" : formatBRL(balanceAfter)}</b> },
  ];

  return (
    <div className="sem-patio">
      <PageHeader
        kicker="FINANCEIRO"
        title={accountName ? `Extrato: ${accountName}` : "Extrato da conta"}
        subtitle={SUBTITLE}
        actions={
          <>
            <AccountsLink />
            {accountId ? (
              <button type="button" className="pat-btn" aria-expanded={filtersOpen} aria-controls="account-statement-filters" onClick={() => setFiltersOpen((value) => !value)}>
                <SlidersHorizontal size={15} aria-hidden="true" />
                Filtrar
              </button>
            ) : null}
            {accountId ? (
              <button type="button" className="pat-btn" disabled={printing === "loading" || !data || data.total === 0} onClick={() => void print()}>
                <Printer size={15} aria-hidden="true" />
                {printing === "loading" ? "Preparando…" : "Imprimir"}
              </button>
            ) : null}
            {account?.active && can("financial_entries:create") ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => setCreating(true)}>
                <Plus size={15} aria-hidden="true" />
                Lançamento avulso
              </button>
            ) : null}
          </>
        }
      />
      {list.stale || totals.stale ? <StaleDataBanner lastUpdatedAt={list.lastUpdatedAt} onRetry={() => void refreshAll()} /> : null}
      {printing === "limit" && (
        <p role="alert">Mais de 2.000 lançamentos: refine os filtros para imprimir o extrato.</p>
      )}
      {printing === "failed" || printing === "changed" ? (
        <div role="alert" className="pat-banner pat-banner--error">
          {printing === "changed" ? "A conta mudou enquanto o extrato era lido, e nada foi impresso. Imprima de novo." : "Não foi possível preparar o extrato inteiro para impressão. Tente de novo."}
        </div>
      ) : null}
      {data && !data.account.active ? <div className="pat-banner pat-banner--info">Conta desativada: o extrato continua aqui, só para consulta.</div> : null}
      {partial ? <div className="pat-banner pat-banner--info">Esta conta também é usada por pátios fora do seu acesso. Você vê os lançamentos dos seus pátios, sem os saldos.</div> : null}
      {accountId ? (
        <div className="pat-kpi-row pat-kpi-row--4 account-statement__indicators" aria-busy={totals.status === "loading" ? true : undefined}>
          <KpiStatCard
            icon={Scale}
            iconColor="var(--color-status-info)"
            iconBg="var(--color-neutral-50)"
            value={money(summary?.accountBalance)}
            label="Saldo atual da conta"
            hint="ver todos os lançamentos"
            pressed={!filters.direction && filters.reconciled === undefined && !filters.paymentMethod}
            onClick={() => filter({ direction: undefined, reconciled: undefined, paymentMethod: undefined })}
            ariaLabel={`Saldo atual da conta: ${money(summary?.accountBalance)} — ver todos os lançamentos do período`}
          />
          <KpiStatCard
            icon={ArrowUpRight}
            iconColor="var(--color-status-success)"
            iconBg="var(--color-neutral-50)"
            value={money(summary?.totals?.inflow)}
            label="Entradas no período"
            pressed={filters.direction === "in"}
            onClick={() => filter({ direction: filters.direction === "in" ? undefined : "in" })}
            ariaLabel={`Entradas no período: ${money(summary?.totals?.inflow)} — filtrar o extrato`}
          />
          <KpiStatCard
            icon={ArrowDownRight}
            iconColor="var(--color-status-warning)"
            iconBg="var(--color-neutral-50)"
            value={money(summary?.totals?.outflow)}
            label="Saídas no período"
            pressed={filters.direction === "out"}
            onClick={() => filter({ direction: filters.direction === "out" ? undefined : "out" })}
            ariaLabel={`Saídas no período: ${money(summary?.totals?.outflow)} — filtrar o extrato`}
          />
          <KpiStatCard
            icon={ListChecks}
            iconColor="var(--color-status-info)"
            iconBg="var(--color-neutral-50)"
            value={pending}
            label="A conciliar no período"
            pressed={filters.reconciled === false}
            onClick={() => filter({ reconciled: filters.reconciled === false ? undefined : false })}
            ariaLabel={`A conciliar no período: ${pending} — filtrar o extrato`}
          />
        </div>
      ) : null}
      <section className="financeiro-bc__panel" aria-label="Extrato da conta">
        <div className="financeiro-bc__toolbar">
          <select
            className="ui-input sem-patio__account"
            aria-label="Conta"
            name="conta"
            value={accountId ?? ""}
            onChange={(event) => navigate(`/finance?aba=extrato${event.currentTarget.value ? `&conta=${encodeURIComponent(event.currentTarget.value)}` : ""}`)}
          >
            <option value="">Escolha a conta</option>
            {accountId && !account ? <option value={accountId}>{accountName ?? "Conta selecionada"}</option> : null}
            {accounts.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div id="account-statement-filters" hidden={!filtersOpen}>
          <div className="financeiro-bc__toolbar">
            <PeriodFields value={{ from: filters.from ?? "", to: filters.to ?? "" }} onChange={(value) => filter({ from: value.from || undefined, to: value.to || undefined })} hint="Pela data do lançamento." />
          </div>
          <div className="financeiro-bc__blocks" role="group" aria-label="Período — clique para escolher">
            {periods.map((item) => (
              <button key={item.key} type="button" className="financeiro-bc__block" aria-pressed={named?.key === item.key} onClick={() => filter({ from: item.from, to: item.to })}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="financeiro-bc__blocks" role="group" aria-label="Meio de pagamento — clique para filtrar">
            {SETTLEMENT_METHODS.map((method) => (
              <button key={method} type="button" className="financeiro-bc__block" aria-pressed={filters.paymentMethod === method} onClick={() => filter({ paymentMethod: filters.paymentMethod === method ? undefined : method })}>
                {paymentMethodLabel(method)}
              </button>
            ))}
          </div>
        </div>
        {chips.length > 0 ? <FilterChips items={chips} /> : null}
        {!accountId ? (
          <EmptyRows>{accounts.source === "fallback" ? "Não foi possível carregar as contas. Atualize a página." : "Escolha a conta para ver o extrato."}</EmptyRows>
        ) : problem ? (
          <p className="pat-banner pat-banner--error" role="alert">
            {problem}
          </p>
        ) : list.status === "loading" || pastEnd ? (
          <LoadingRows />
        ) : list.data === "changed" ? (
          <StatePanel tone="error" embedded title="O extrato mudou" detail="Volte à primeira página para ver os lançamentos atualizados."
            actions={<StatePanelAction label="Voltar à primeira página" onClick={() => {
              setOpen(null);
              setPage(({ size }) => ({ size, offset: 0 }));
            }} />}
          />
        ) : list.status === "error" || !data ? (
          <LoadFailed what="o extrato" onRetry={() => void refreshAll()} />
        ) : data.rows.length === 0 ? (
          <EmptyRows>{chips.length > 0 ? "Nenhum lançamento para este filtro." : "Nenhum lançamento nesta conta ainda."}</EmptyRows>
        ) : (
          <>
            <div className="sem-patio__scroll account-statement__scroll">
              <DenseTable
                columns={columns}
                rows={data.rows}
                keyForRow={({ entry }) => entry.id}
                sort={null}
                onSort={() => undefined}
                onRowClick={({ entry }) => setOpen((current) => (current === entry.id ? null : entry.id))}
                expandedKey={open}
                renderDetail={(row) => <StatementDetail row={row} accountId={accountId} />}
                cellTitle={({ entry }, key) => (key === "text" ? entryText(entry) : undefined)}
              />
            </div>
            <TablePager
              pageSize={page.size}
              onPageSize={(size) => {
                setOpen(null);
                setPage({ size, offset: 0 });
              }}
              rangeLabel={`${page.offset + 1}–${page.offset + data.rows.length} de ${data.total}`}
              onPrev={() => {
                setOpen(null);
                setPage((current) => ({ ...current, offset: Math.max(0, current.offset - current.size) }));
              }}
              onNext={() => {
                setOpen(null);
                setPage((current) => ({ ...current, offset: current.offset + current.size, snapshot: data.snapshot }));
              }}
              canPrev={page.offset > 0}
              canNext={page.offset + data.rows.length < data.total}
            />
          </>
        )}
      </section>
      {creating ? (
        <LancamentoAvulsoForm
          accounts={accounts.items}
          canReadYards={can("yard:read")}
          initialAccountId={accountId ?? undefined}
          history={history}
          onCreate={actions.createEntry}
          onCreated={() => {
            setCreating(false);
            void refreshAll();
          }}
          onUncertain={() => void refreshAll()}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {document ? <AccountStatementPrintPortal key={document.statement.account.id} {...document} onDone={printed} /> : null}
    </div>
  );
}

function StatementDetail({ row: { entry, balanceAfter }, accountId }: { readonly row: StatementRow; readonly accountId: string }) {
  const { session } = useAuth();
  const { permissions } = usePermissions();
  const canOpenStatement = useFinanceStatementAccess();
  const canReconcile = canOpenFinanceSubscreen(permissions, "reconciliation") && permissions.includes("financial_entries:update");
  const canReverse = permissions.includes("financial_entries:reverse");
  const financeiro = canOpenStatement && (canReconcile || canReverse)
    ? accountDayHref(accountId, saoPauloDay(entry.occurredAt), entry.id)
    : null;
  const side = entry.direction === "in" ? "receivable" : "payable";
  const canReadTitle = hasFinanceTitleScreen(permissions, session?.user.backendRoles, side)
    && (permissions.includes("financial_titles:read") || permissions.includes(FINANCE_TITLE_SCREENS[side].read));
  const title = entry.titleId && canReadTitle
    ? `${FINANCE_TITLE_SCREENS[side].path}&filtro=titulo:${encodeURIComponent(entry.titleId)}`
    : null;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Data">{day(entry.occurredAt)}</DetailProp>
          <DetailProp label="Lançamento">{entryText(entry)}</DetailProp>
          {entry.category ? <DetailProp label="Categoria">{entry.category}</DetailProp> : null}
          <DetailProp label="Meio">{paymentMethodLabel(entry.paymentMethod)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label={entry.direction === "in" ? "Entrada" : "Saída"}>{formatBRL(entry.amount)}</DetailProp>
          {balanceAfter === null ? null : <DetailProp label="Saldo depois deste lançamento">{formatBRL(balanceAfter)}</DetailProp>}
          <DetailProp label="Conciliação">{reconciliationPill(entry)}</DetailProp>
          {entry.reconciliationRef ? <DetailProp label="Ref. do extrato do banco">{entry.reconciliationRef}</DetailProp> : null}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {financeiro ? (
          <Link className="pat-btn" to={financeiro}>
            <ExternalLink size={14} aria-hidden="true" />
            Conciliar ou estornar no Financeiro
          </Link>
        ) : null}
        {title ? (
          <Link className="pat-btn" to={title}>
            <Receipt size={14} aria-hidden="true" />
            Abrir o título
          </Link>
        ) : null}
      </div>
    </div>
  );
}
