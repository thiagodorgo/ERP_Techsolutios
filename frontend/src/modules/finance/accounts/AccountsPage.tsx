import { Landmark, Plus, Search, Wallet, WalletCards, Scale } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { DetailProp, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatusPill, TablePager } from "../../../components/patterns";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { cashScope } from "../dashboard/cash-scope";
import { getFinancialSummaryFromApi } from "../dashboard/financial-summary.service";
import { financeErrorMessage } from "../entries/finance-errors";
import { FilterChips, type FilterChipItem } from "../pages/views/FinanceiroViewA";
import { formatBRL } from "../titles/financial-titles.adapter";
import { useLastPage } from "../useLastPage";
import { useServerRead } from "../useServerRead";
import { EmptyRows, LoadFailed, LoadingRows } from "../yard-stamps/YardStampsParts";
import { NovaContaModal } from "./components/NovaContaModal";
import { getAccountKindLabel } from "./financial-accounts.adapter";
import { createFinancialAccount, deactivateFinancialAccount, getFinancialAccountBalance, readFinancialAccount, searchFinancialAccounts, updateFinancialAccount } from "./financial-accounts.service";
import type { FinancialAccount, FinancialAccountBalance, FinancialAccountKind } from "./financial-accounts.types";
import { useFinanceApiContext } from "./useFinancialAccounts";

// B-LEG-M04-07 (07d) — Contas (`/finance?aba=contas`): bancos, caixas e carteiras, com saldo, edição e desativação.
// Tela-modelo: `yard-stamps/YardStampsPage.tsx`. Saldos e quantidades vêm do servidor. Editar e desativar seguem
// `financial_accounts:update`; criar, `financial_accounts:create`.

const KINDS = [
  { kind: "bank", icon: Landmark, label: "Contas bancárias" },
  { kind: "cash", icon: Wallet, label: "Caixas" },
  { kind: "wallet", icon: WalletCards, label: "Carteiras digitais" },
] as const satisfies readonly { readonly kind: FinancialAccountKind; readonly icon: unknown; readonly label: string }[];

export function AccountsPage() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const { context } = useFinanceApiContext();
  if (!can("financial_accounts:read")) return <Forbidden />;
  return <AccountsContent key={`${context.tenantId}|${session?.user.id}`} />;
}

const SUBTITLE = "Bancos, caixas e carteiras da organização, com o saldo de cada um.";

function Forbidden() {
  return (
    <div className="sem-patio">
      <PageHeader kicker="FINANCEIRO" title="Contas" subtitle={SUBTITLE} actions={<BackLink />} />
      <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui as contas desta organização. Fale com o administrador." />
    </div>
  );
}

function BackLink() {
  return (
    <Link className="pat-btn" to="/finance">
      <Landmark size={15} aria-hidden="true" />
      Ir ao Financeiro
    </Link>
  );
}

type Row = { readonly account: FinancialAccount; readonly balance: FinancialAccountBalance | null };

function AccountsContent() {
  const { can } = usePermissions();
  const { context } = useFinanceApiContext();
  const [filters, setFilters] = useState<{ readonly kind?: FinancialAccountKind; readonly search?: string; readonly includeInactive?: boolean }>({});
  const [searchText, setSearchText] = useState("");
  const [page, setPage] = useState({ size: 20, offset: 0 });
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<FinancialAccount | null>(null);

  const list = useServerRead(JSON.stringify([filters, page]), async () => {
    const result = await searchFinancialAccounts(context, { ...filters, limit: page.size, offset: page.offset });
    const rows = await Promise.all(
      result.items.map(async (account): Promise<Row> => ({ account, balance: account.active ? await getFinancialAccountBalance(context, account.id) : null })),
    );
    return { rows, total: result.pagination.total };
  });
  const totals = useServerRead("totais", async () => {
    const [summary, ...counts] = await Promise.all([
      getFinancialSummaryFromApi(context),
      ...KINDS.map(({ kind }) => searchFinancialAccounts(context, { kind, limit: 1, offset: 0 }).then((result) => result.pagination.total)),
    ]);
    return { cash: summary.source === "api" ? cashScope(summary.cash) : null, counts };
  });
  const pastEnd = useLastPage(page, list.data?.total, setPage);
  const refreshAll = async () => {
    await Promise.all([list.refresh(), totals.refresh()]);
  };
  useAutoRefresh(refreshAll);

  if (list.status === "forbidden") return <Forbidden />;

  const filter = (next: typeof filters) => {
    setFilters((current) => ({ ...current, ...next }));
    setPage((current) => ({ ...current, offset: 0 }));
    setOpen(null);
    setNotice(null);
  };
  const clearAll = () => {
    setSearchText("");
    filter({ kind: undefined, search: undefined, includeInactive: undefined });
  };
  const changed = (text: string) => {
    setCreating(false);
    setEditing(null);
    setNotice(text);
    void refreshAll();
  };

  const chips: FilterChipItem[] = [];
  if (filters.kind) chips.push({ key: "tipo", label: getAccountKindLabel(filters.kind), clearLabel: "Limpar o tipo", onClear: () => filter({ kind: undefined }) });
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
  if (filters.includeInactive) chips.push({ key: "inativas", label: "Com as desativadas", clearLabel: "Esconder as desativadas", onClear: () => filter({ includeInactive: undefined }) });

  const columns: readonly DenseColumn<Row>[] = [
    { key: "name", header: "CONTA", render: ({ account }) => <b>{account.name}</b> },
    { key: "kind", header: "TIPO", width: "18%", render: ({ account }) => getAccountKindLabel(account.kind) },
    { key: "bank", header: "BANCO", width: "22%", render: ({ account }) => account.bankName ?? "—" },
    { key: "status", header: "SITUAÇÃO", width: "14%", render: ({ account }) => <AccountStatus active={account.active} /> },
    { key: "balance", header: "SALDO", width: "17%", align: "right", tabular: true, render: (row) => <b>{balanceText(row)}</b> },
  ];

  const waitingText = totals.status === "loading" ? "…" : "Indisponível";
  const cash = totals.data?.cash;
  const totalText = cash?.value ?? waitingText;
  const totalLabel = cash?.partial ? "Saldo das contas do seu acesso" : "Saldo de todas as contas";
  const data = list.data;
  return (
    <div className="sem-patio">
      <PageHeader
        kicker="FINANCEIRO"
        title="Contas"
        subtitle={SUBTITLE}
        actions={
          <>
            <BackLink />
            {can("financial_accounts:create") ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => setCreating(true)}>
                <Plus size={15} aria-hidden="true" />
                Nova conta
              </button>
            ) : null}
          </>
        }
      />
      {list.stale || totals.stale ? <StaleDataBanner lastUpdatedAt={list.lastUpdatedAt} onRetry={() => void refreshAll()} /> : null}
      {notice ? (
        <div role="status" className="pat-banner pat-banner--info">
          {notice}
        </div>
      ) : null}
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={totals.status === "loading" ? true : undefined}>
        <KpiStatCard
          icon={Scale}
          iconColor="var(--color-status-success)"
          iconBg="var(--color-neutral-50)"
          value={totalText}
          label={totalLabel}
          hint={cash?.partial ? cash.hint : "ver a lista completa"}
          pressed={chips.length === 0}
          onClick={clearAll}
          ariaLabel={`${totalLabel}: ${totalText}${cash?.partial ? `, ${cash.hint}` : ""} — ver a lista completa`}
        />
        {KINDS.map(({ kind, icon, label }, index) => {
          const count = totals.data?.counts[index];
          const value = count === undefined ? waitingText : count.toLocaleString("pt-BR");
          return (
            <KpiStatCard
              key={kind}
              icon={icon}
              iconColor="var(--color-status-info)"
              iconBg="var(--color-neutral-50)"
              value={value}
              label={label}
              hint="ativas"
              pressed={filters.kind === kind}
              onClick={() => filter({ kind: filters.kind === kind ? undefined : kind })}
              ariaLabel={`${label}: ${value} — filtrar a lista`}
            />
          );
        })}
      </div>
      <section className="financeiro-bc__panel" aria-label="Contas">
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
            <span className="sr-only">Buscar por nome, banco ou número da conta</span>
            <input type="search" name="busca" value={searchText} placeholder="Nome, banco ou número" onChange={(event) => setSearchText(event.currentTarget.value)} />
          </label>
          <button type="submit" className="pat-btn">
            Buscar
          </button>
          <button type="button" className="financeiro-bc__block" aria-pressed={filters.includeInactive === true} onClick={() => filter({ includeInactive: filters.includeInactive ? undefined : true })}>
            Mostrar desativadas
          </button>
        </form>
        {chips.length > 0 ? <FilterChips items={chips} /> : null}
        {list.status === "loading" || pastEnd ? (
          <LoadingRows />
        ) : list.status === "error" || !data ? (
          <LoadFailed what="as contas" onRetry={() => void refreshAll()} />
        ) : data.rows.length === 0 ? (
          <EmptyRows>{chips.length > 0 ? "Nenhuma conta para este filtro." : "Nenhuma conta cadastrada ainda."}</EmptyRows>
        ) : (
          <>
            <div className="sem-patio__scroll">
              <DenseTable
                columns={columns}
                rows={data.rows}
                keyForRow={(row) => row.account.id}
                sort={null}
                onSort={() => undefined}
                onRowClick={(row) => setOpen((current) => (current === row.account.id ? null : row.account.id))}
                expandedKey={open}
                renderDetail={(row) => (
                  <AccountDetail
                    row={row}
                    onEdit={setEditing}
                    onDeactivated={() => {
                      setOpen(null);
                      changed(`Conta ${row.account.name} desativada. O extrato dela continua disponível.`);
                    }}
                  />
                )}
                cellTitle={(row, key) => (key === "name" ? row.account.name : key === "bank" ? (row.account.bankName ?? undefined) : undefined)}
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
                setPage((current) => ({ ...current, offset: current.offset + current.size }));
              }}
              canPrev={page.offset > 0}
              canNext={page.offset + data.rows.length < data.total}
            />
          </>
        )}
      </section>
      {creating ? <NovaContaModal onClose={() => setCreating(false)} onCreate={(payload) => createFinancialAccount(context, payload)} onCreated={(account) => changed(`Conta ${account.name} cadastrada.`)} /> : null}
      {editing ? (
        <NovaContaModal
          key={editing.id}
          editing={editing}
          onClose={() => setEditing(null)}
          onUpdate={(patch) => updateFinancialAccount(context, editing.id, patch)}
          onCreated={(account) => changed(`Conta ${account.name} atualizada.`)}
        />
      ) : null}
    </div>
  );
}

const balanceText = ({ account, balance }: Row) => (balance ? formatBRL(balance.balance) : account.active ? "Indisponível" : "—");

function AccountStatus({ active }: { readonly active: boolean }) {
  return active ? <StatusPill label="Ativa" bg="#ECFDF5" fg="#059669" dot="#22C55E" /> : <StatusPill label="Desativada" bg="#F1F5F9" fg="#64748B" dot="#94A3B8" />;
}

/** A lista não traz agência nem número: o detalhe lê a conta inteira ao abrir, e é dela que a edição parte. */
function AccountDetail({ row, onEdit, onDeactivated }: { readonly row: Row; readonly onEdit: (account: FinancialAccount) => void; readonly onDeactivated: () => void }) {
  const { can } = usePermissions();
  const { context } = useFinanceApiContext();
  const { account, balance } = row;
  const detail = useServerRead(account.id, () => readFinancialAccount(context, account.id));
  const [step, setStep] = useState<"idle" | "confirm" | "sending">("idle");
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const canUpdate = can("financial_accounts:update") && account.active;

  async function deactivate() {
    if (sending.current) return;
    sending.current = true;
    setStep("sending");
    setError(null);
    try {
      await deactivateFinancialAccount(context, account.id);
      onDeactivated();
    } catch (caught) {
      setError(accountErrorMessage(caught));
      setStep("confirm");
    } finally {
      sending.current = false;
    }
  }

  if (detail.status === "loading") return <LoadingRows />;
  if (!detail.data) return <LoadFailed what="esta conta" onRetry={() => void detail.refresh()} />;
  const full = detail.data;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Conta">{full.name}</DetailProp>
          <DetailProp label="Tipo">{getAccountKindLabel(full.kind)}</DetailProp>
          {full.bankName ? <DetailProp label="Banco">{full.bankName}</DetailProp> : null}
          {full.agency ? <DetailProp label="Agência">{full.agency}</DetailProp> : null}
          {full.accountNumber ? <DetailProp label="Número">{full.accountNumber}</DetailProp> : null}
        </div>
        <div className="pat-ab-detail-col">
          {balance ? (
            <>
              <DetailProp label="Saldo inicial">{formatBRL(balance.openingBalance)}</DetailProp>
              <DetailProp label="Entradas">{formatBRL(balance.inflow)}</DetailProp>
              <DetailProp label="Saídas">{formatBRL(balance.outflow)}</DetailProp>
              <DetailProp label="Saldo">{formatBRL(balance.balance)}</DetailProp>
            </>
          ) : (
            <DetailProp label="Saldo">{account.active ? "Indisponível agora" : "Veja no extrato"}</DetailProp>
          )}
        </div>
      </div>
      {error ? (
        <div className="ui-alert ui-alert--danger" role="alert">
          {error}
        </div>
      ) : null}
      <div className="pat-ab-detail-actions">
        {can("financial_entries:read") ? (
          <Link className="pat-btn pat-btn--primary" to={`/finance?aba=extrato&conta=${encodeURIComponent(account.id)}`}>
            Ver extrato
          </Link>
        ) : null}
        {canUpdate && step === "idle" ? (
          <>
            <button type="button" className="pat-btn" onClick={() => onEdit(full)}>
              Editar
            </button>
            <button type="button" className="pat-btn" onClick={() => setStep("confirm")}>
              Desativar
            </button>
          </>
        ) : null}
        {step !== "idle" ? (
          <>
            <span>{`Desativar ${account.name}? Ela deixa de aparecer nas baixas e nos lançamentos novos.`}</span>
            <button type="button" className="pat-btn pat-btn--primary" disabled={step === "sending"} onClick={() => void deactivate()}>
              {step === "sending" ? "Desativando…" : "Confirmar desativação"}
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

/** Recusas que só esta tela alcança; o resto usa a lista comum do Financeiro. */
function accountErrorMessage(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (reason === "account_scope_forbidden") return "Esta conta também é usada por pátios fora do seu acesso. Peça a alteração a quem vê a organização inteira.";
  if (reason === "account_not_found") return "Esta conta não está mais ativa. Atualize a lista.";
  return financeErrorMessage(error);
}
