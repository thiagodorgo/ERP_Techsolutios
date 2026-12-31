import { ArrowDownRight, ArrowUpRight, CalendarDays, CalendarRange, ExternalLink, History, Landmark, Receipt, Search, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { DetailProp, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, TablePager } from "../../../components/patterns";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useFinancialAccounts } from "../accounts/useFinancialAccounts";
import { financeErrorMessage, financeErrorReason } from "../entries/finance-errors";
import { paymentMethodLabel, useFinanceActions } from "../entries/useFinanceActions";
import { accountDayHref } from "../pages/financeiro.state";
import { FilterChips, type FilterChipItem } from "../pages/views/FinanceiroViewA";
import { formatBRL } from "../titles/financial-titles.adapter";
import { useLastPage } from "../useLastPage";
import { useServerRead } from "../useServerRead";
import { PeriodFields, periodProblem } from "../yard-stamps/YardStampsFilters";
import { EmptyRows, LoadFailed, LoadingRows } from "../yard-stamps/YardStampsParts";
import { listSettlements, type Settlement, type SettlementFilters, type SettlementView } from "./settlements.service";
import { settlementPeriods, type SettlementPeriod } from "./settlement-periods";

// B-LEG-M04-07 (07b) — Recebidos e Pagos (`/finance?aba=recebidos|pagos`): o dinheiro que já andou, uma linha por baixa.
// Tela-modelo: `yard-stamps/YardStampsPage.tsx` (subtela própria do Financeiro, uma aparência) e a lista do Financeiro.
// Os indicadores e o total do filtro vêm somados do servidor. O estorno segue `financial_entries:reverse`.

export const SETTLEMENT_METHODS = ["pix", "transfer", "boleto", "cash", "card", "check", "counter_received"] as const;

const COPY = {
  received: { title: "Recebidos", subtitle: "Tudo o que os clientes já pagaram, pela data do recebimento.", party: "Cliente", day: "Recebido em", one: "recebimento", many: "recebimentos", sum: "Recebido", tab: "rec", other: "paid" },
  paid: { title: "Pagos", subtitle: "Tudo o que a organização já pagou, pela data do pagamento.", party: "Fornecedor", day: "Pago em", one: "pagamento", many: "pagamentos", sum: "Pago", tab: "pag", other: "received" },
} as const satisfies Readonly<Record<SettlementView, unknown>>;

const PATH: Readonly<Record<SettlementView, string>> = { received: "/finance?aba=recebidos", paid: "/finance?aba=pagos" };

export function settlementViewOf(search: string): SettlementView | null {
  const tab = new URLSearchParams(search).get("aba");
  return tab === "recebidos" ? "received" : tab === "pagos" ? "paid" : null;
}

/** `&pessoa=<cadastro>`: chega do detalhe do cliente ou do fornecedor. Endereço inválido não filtra nem consulta. */
function settlementPartyOf(search: string): string | undefined {
  const value = new URLSearchParams(search).get("pessoa") ?? "";
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
}

const day = (iso: string) => (saoPauloDay(iso) ?? "").split("-").reverse().join("/") || "—";
const plural = (count: number, one: string, many: string) => `${count.toLocaleString("pt-BR")} ${count === 1 ? one : many}`;

export function SettlementsPage({ view }: { readonly view: SettlementView }) {
  const { can } = usePermissions();
  const { session } = useAuth();
  const partyId = settlementPartyOf(useLocation().search);
  const accounts = useFinancialAccounts({ enabled: can("financial_accounts:read") });
  const side = view === "received" ? "financial_receivables:read" : "financial_payables:read";
  if (!can("financial_entries:read") || !(can("financial_titles:read") || can(side))) return <Forbidden view={view} />;
  // Trocar de organização ou de lado recomeça a tela: nenhum filtro nem linha passa de um para o outro.
  return <SettlementsContent key={`${accounts.context.tenantId}|${session?.user.id}|${view}|${partyId}`} view={view} partyId={partyId} accounts={accounts} />;
}

function Header({ view }: { readonly view: SettlementView }) {
  const copy = COPY[view];
  return (
    <PageHeader
      kicker="FINANCEIRO"
      title={copy.title}
      subtitle={copy.subtitle}
      actions={
        <>
          <Link className="pat-btn" to={PATH[copy.other]}>
            <Receipt size={15} aria-hidden="true" />
            {`Ver ${COPY[copy.other].title.toLocaleLowerCase("pt-BR")}`}
          </Link>
          <Link className="pat-btn" to={`/finance?aba=${copy.tab}`}>
            <Landmark size={15} aria-hidden="true" />
            Ir ao Financeiro
          </Link>
        </>
      }
    />
  );
}

function Forbidden({ view }: { readonly view: SettlementView }) {
  return (
    <div className="sem-patio">
      <Header view={view} />
      <StatePanel tone="forbidden" title="Acesso não permitido" detail={`Seu perfil não inclui ${view === "received" ? "os recebimentos" : "os pagamentos"} desta organização. Fale com o administrador.`} />
    </div>
  );
}

function SettlementsContent({ view, partyId, accounts }: { readonly view: SettlementView; readonly partyId: string | undefined; readonly accounts: ReturnType<typeof useFinancialAccounts> }) {
  const copy = COPY[view];
  const { can } = usePermissions();
  const context = accounts.context;
  const actions = useFinanceActions(context);
  const [filters, setFilters] = useState<SettlementFilters>({ partyId });
  const [searchText, setSearchText] = useState("");
  const [page, setPage] = useState({ size: 20, offset: 0 });
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const problem = periodProblem({ from: filters.from ?? "", to: filters.to ?? "" });
  const [periods] = useState(() => settlementPeriods());
  const list = useServerRead(JSON.stringify([view, filters, page]), () => listSettlements(context, view, filters, { limit: page.size, offset: page.offset }), problem === null);
  const totals = useServerRead(`totais|${view}`, () =>
    Promise.all(periods.map((period) => listSettlements(context, view, { from: period.from, to: period.to }, { limit: 1, offset: 0 }))),
  );
  const pastEnd = useLastPage(page, list.data?.count, setPage);
  const refreshList = list.refresh;
  const refreshTotals = totals.refresh;
  const refreshAll = async () => {
    await Promise.all([refreshList(), refreshTotals()]);
  };
  useAutoRefresh(refreshAll);

  if (list.status === "forbidden") return <Forbidden view={view} />;

  const filter = (next: SettlementFilters) => {
    setFilters((current) => ({ ...current, ...next }));
    setPage((current) => ({ ...current, offset: 0 }));
    setOpen(null);
    setNotice(null);
  };
  const isPeriod = (period: SettlementPeriod) => filters.from === period.from && filters.to === period.to;
  const accountName = (id: string) => accounts.items.find((account) => account.id === id)?.name ?? null;

  const chips: FilterChipItem[] = [];
  if (filters.from || filters.to) {
    const named = periods.find(isPeriod)?.label;
    const civil = (value: string) => value.split("-").reverse().join("/");
    const label = named ?? [filters.from && `de ${civil(filters.from)}`, filters.to && `até ${civil(filters.to)}`].filter(Boolean).join(" ");
    chips.push({ key: "periodo", label, clearLabel: "Limpar o período", onClear: () => filter({ from: undefined, to: undefined }) });
  }
  if (filters.paymentMethod) chips.push({ key: "meio", label: paymentMethodLabel(filters.paymentMethod), clearLabel: "Limpar o meio de pagamento", onClear: () => filter({ paymentMethod: undefined }) });
  if (filters.accountId) chips.push({ key: "conta", label: accountName(filters.accountId) ?? "Conta selecionada", clearLabel: "Limpar a conta", onClear: () => filter({ accountId: undefined }) });
  if (filters.partyId) chips.push({ key: "pessoa", label: list.data?.items[0]?.partyName ?? `${copy.party} escolhido`, clearLabel: `Limpar o ${copy.party.toLocaleLowerCase("pt-BR")}`, onClear: () => filter({ partyId: undefined }) });
  if (filters.search)
    chips.push({
      key: "busca",
      label: `“${filters.search}”`,
      clearLabel: "Limpar a busca",
      onClear: () => {
        setSearchText("");
        filter({ search: undefined });
      },
    });

  const data = problem ? null : list.data;
  const columns: readonly DenseColumn<Settlement>[] = [
    { key: "day", header: copy.day.toLocaleUpperCase("pt-BR"), width: "14%", tabular: true, render: (row) => day(row.occurredAt) },
    { key: "party", header: copy.party.toLocaleUpperCase("pt-BR"), render: (row) => <b>{row.partyName}</b> },
    { key: "document", header: "DOCUMENTO", width: "17%", render: (row) => row.document ?? "—" },
    { key: "method", header: "MEIO", width: "15%", render: (row) => paymentMethodLabel(row.paymentMethod) },
    { key: "amount", header: "VALOR", width: "15%", align: "right", tabular: true, render: (row) => <b>{formatBRL(row.amount)}</b> },
  ];

  return (
    <div className="sem-patio">
      <Header view={view} />
      {list.stale || totals.stale ? <StaleDataBanner lastUpdatedAt={list.lastUpdatedAt} onRetry={() => void refreshAll()} /> : null}
      {notice ? (
        <div role="status" className="pat-banner pat-banner--info">
          {notice}
        </div>
      ) : null}
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={totals.status === "loading" ? true : undefined}>
        {periods.map((period, index) => {
          const total = totals.data?.[index];
          const value = total ? formatBRL(total.total) : totals.status === "loading" ? "…" : "Indisponível";
          const hint = total ? plural(total.count, copy.one, copy.many) : totals.status === "loading" ? "carregando" : "o servidor não respondeu";
          return (
            <KpiStatCard
              key={period.key}
              icon={index === 0 ? (view === "received" ? ArrowUpRight : ArrowDownRight) : index === 1 ? CalendarDays : index === 2 ? CalendarRange : History}
              iconColor={view === "received" ? "var(--color-status-success)" : "var(--color-status-warning)"}
              iconBg="var(--color-neutral-50)"
              value={value}
              label={`${copy.sum} ${period.phrase}`}
              hint={hint}
              pressed={isPeriod(period)}
              onClick={() => filter(isPeriod(period) ? { from: undefined, to: undefined } : { from: period.from, to: period.to })}
              ariaLabel={`${copy.sum} ${period.phrase}: ${value}, ${hint} — filtrar a lista`}
            />
          );
        })}
      </div>
      <section className="financeiro-bc__panel" aria-label={copy.title}>
        <form
          className="financeiro-bc__toolbar"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            filter({ search: searchText.trim() || undefined });
          }}
        >
          <label className="pat-os-search">
            <Search size={14} aria-hidden="true" />
            <span className="sr-only">{`Buscar por documento ou ${copy.party.toLocaleLowerCase("pt-BR")}`}</span>
            <input type="search" name="busca" value={searchText} placeholder={`Documento ou ${copy.party.toLocaleLowerCase("pt-BR")}`} onChange={(event) => setSearchText(event.currentTarget.value)} />
          </label>
          <button type="submit" className="pat-btn">
            Buscar
          </button>
          <PeriodFields value={{ from: filters.from ?? "", to: filters.to ?? "" }} onChange={(value) => filter({ from: value.from || undefined, to: value.to || undefined })} hint={`Pela data do ${copy.one}.`} />
          {accounts.items.length > 0 ? (
            <select className="ui-input sem-patio__account" aria-label="Conta" name="conta" value={filters.accountId ?? ""} onChange={(event) => filter({ accountId: event.currentTarget.value || undefined })}>
              <option value="">Todas as contas</option>
              {accounts.items.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          ) : null}
        </form>
        <div className="financeiro-bc__blocks" role="group" aria-label="Meio de pagamento — clique para filtrar">
          {SETTLEMENT_METHODS.map((method) => (
            <button
              key={method}
              type="button"
              className="financeiro-bc__block"
              aria-pressed={filters.paymentMethod === method}
              onClick={() => filter({ paymentMethod: filters.paymentMethod === method ? undefined : method })}
            >
              {paymentMethodLabel(method)}
            </button>
          ))}
        </div>
        {chips.length > 0 ? <FilterChips items={chips} /> : null}
        {problem ? (
          <p className="pat-banner pat-banner--error" role="alert">
            {problem}
          </p>
        ) : list.status === "loading" || pastEnd ? (
          <LoadingRows />
        ) : list.status === "error" || !data ? (
          <LoadFailed what={`os ${copy.many}`} onRetry={() => void refreshAll()} />
        ) : data.items.length === 0 ? (
          <EmptyRows>{chips.length > 0 ? `Nenhum ${copy.one} para este filtro.` : `Nenhum ${copy.one} registrado ainda.`}</EmptyRows>
        ) : (
          <>
            <p className="sem-patio__note" role="status" style={{ margin: 0, padding: "10px 18px" }}>
              {`${plural(data.count, copy.one, copy.many)} neste filtro · total `}
              <b className="sem-patio__money">{formatBRL(data.total)}</b>
            </p>
            <div className="sem-patio__scroll">
              <DenseTable
                columns={columns}
                rows={data.items}
                keyForRow={(row) => row.entryId}
                sort={null}
                onSort={() => undefined}
                onRowClick={(row) => setOpen((current) => (current === row.entryId ? null : row.entryId))}
                expandedKey={open}
                renderDetail={(row) => (
                  <SettlementDetail
                    settlement={row}
                    view={view}
                    accountName={accountName(row.accountId)}
                    canReverse={can("financial_entries:reverse")}
                    onReverse={(reason) => actions.reverseEntry(row.entryId, reason)}
                    onReversed={() => {
                      setOpen(null);
                      setNotice(`${view === "received" ? "Recebimento" : "Pagamento"} estornado. O título voltou a ter saldo em aberto.`);
                      void refreshAll();
                    }}
                  />
                )}
                cellTitle={(row, key) => (key === "party" ? row.partyName : key === "document" ? (row.document ?? undefined) : undefined)}
              />
            </div>
            <TablePager
              pageSize={page.size}
              onPageSize={(size) => {
                setOpen(null);
                setPage({ size, offset: 0 });
              }}
              rangeLabel={`${page.offset + 1}–${page.offset + data.items.length} de ${data.count}`}
              onPrev={() => {
                setOpen(null);
                setPage((current) => ({ ...current, offset: Math.max(0, current.offset - current.size) }));
              }}
              onNext={() => {
                setOpen(null);
                setPage((current) => ({ ...current, offset: current.offset + current.size }));
              }}
              canPrev={page.offset > 0}
              canNext={page.offset + data.items.length < data.count}
            />
          </>
        )}
      </section>
    </div>
  );
}

/** Estorno em dois passos. Conta desativada: o servidor pede o motivo e o campo aparece. */
function SettlementDetail({
  settlement,
  view,
  accountName,
  canReverse,
  onReverse,
  onReversed,
}: {
  readonly settlement: Settlement;
  readonly view: SettlementView;
  readonly accountName: string | null;
  readonly canReverse: boolean;
  readonly onReverse: (reason?: string) => Promise<unknown>;
  readonly onReversed: () => void;
}) {
  const copy = COPY[view];
  const [step, setStep] = useState<"idle" | "confirm" | "sending">("idle");
  const [needsReason, setNeedsReason] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const statement = accountDayHref(settlement.accountId, saoPauloDay(settlement.occurredAt), settlement.entryId);

  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    setStep("sending");
    setError(null);
    try {
      await onReverse(needsReason ? reason.trim() : undefined);
      onReversed();
    } catch (caught) {
      if (financeErrorReason(caught) === "undo_reason_required") setNeedsReason(true);
      setError(settlementErrorMessage(caught));
      setStep("confirm");
    } finally {
      sending.current = false;
    }
  }

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label={copy.party}>{settlement.partyName}</DetailProp>
          {settlement.document ? <DetailProp label="Documento">{settlement.document}</DetailProp> : null}
          <DetailProp label={copy.day}>{day(settlement.occurredAt)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor">{formatBRL(settlement.amount)}</DetailProp>
          {settlement.abatement > 0 ? <DetailProp label="Abatimento">{formatBRL(settlement.abatement)}</DetailProp> : null}
          {settlement.legacyDifference > 0 ? <DetailProp label="Diferença do sistema antigo">{formatBRL(settlement.legacyDifference)}</DetailProp> : null}
          {settlement.authorMissing ? <DetailProp label="Autor da baixa">não registrado</DetailProp> : null}
          <DetailProp label="Meio">{paymentMethodLabel(settlement.paymentMethod)}</DetailProp>
          {accountName ? <DetailProp label="Conta">{accountName}</DetailProp> : null}
        </div>
      </div>
      {error ? (
        <div className="ui-alert ui-alert--danger" role="alert">
          {error}
        </div>
      ) : null}
      {step !== "idle" && needsReason ? (
        <label className="ui-field">
          <span>Motivo (obrigatório)</span>
          <textarea className="ui-input sem-patio__reason" name="motivo" rows={2} maxLength={500} value={reason} disabled={step === "sending"} onChange={(event) => setReason(event.currentTarget.value)} />
        </label>
      ) : null}
      <div className="pat-ab-detail-actions">
        <Link className="pat-btn" to={`/finance?aba=${copy.tab}&filtro=titulo:${encodeURIComponent(settlement.titleId)}`}>
          <Receipt size={14} aria-hidden="true" />
          Abrir o título
        </Link>
        {statement ? (
          <Link className="pat-btn" to={statement}>
            <ExternalLink size={14} aria-hidden="true" />
            Ver no extrato
          </Link>
        ) : null}
        {settlement.legacyDifference > 0 ? <span>Conta quitada no sistema antigo: esta baixa não pode ser estornada.</span> : null}
        {canReverse && settlement.legacyDifference === 0 && step === "idle" ? (
          <button type="button" className="pat-btn" onClick={() => setStep("confirm")}>
            <Undo2 size={14} aria-hidden="true" />
            Estornar
          </button>
        ) : null}
        {step !== "idle" ? (
          <>
            <span>{`Estornar ${formatBRL(settlement.amount)} de ${settlement.partyName}? O título volta a ficar em aberto.`}</span>
            <button type="button" className="pat-btn pat-btn--primary" disabled={step === "sending" || (needsReason && reason.trim() === "")} onClick={() => void confirm()}>
              {step === "sending" ? "Estornando…" : "Confirmar estorno"}
            </button>
            <button type="button" className="pat-btn" disabled={step === "sending"} onClick={() => setStep("idle")}>
              Manter
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Recusas do estorno que só esta tela alcança; o resto usa a lista comum do Financeiro. */
function settlementErrorMessage(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (reason === "entry_reconciled") return "Este lançamento está conciliado. Desfaça a conciliação no extrato antes de estornar.";
  if (reason === "already_reversed") return "Este lançamento já foi estornado. Atualize a lista.";
  if (reason === "legacy_difference_immutable") return "Esta conta foi quitada no sistema antigo. A baixa não pode ser estornada.";
  if (reason === "cheque_entry_immutable") return "Esta baixa veio de um cheque. O desfazer é feito em Cheques.";
  return financeErrorMessage(error);
}
