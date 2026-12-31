import { AlertTriangle, CheckCircle2, CreditCard, Landmark, Plus, ReceiptText } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { ActivePill, DetailProp, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatusPill, TablePager } from "../../../components/patterns";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { YARD_CASH_PATH, canAccessYardCash } from "../../../layouts/appSidebarNav";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useFinanceApiContext, useFinancialAccounts } from "../accounts/useFinancialAccounts";
import { useFinancialCategories } from "../classifications/useFinancialCategories";
import { useFinanceActions } from "../entries/useFinanceActions";
import { FilterChips, type FilterChipItem } from "../pages/views/FinanceiroViewA";
import { FINANCE_TITLE_SCREENS } from "../screen-access";
import { BaixaAgrupadaModal } from "../settlement-batch/BaixaAgrupadaModal";
import { useFinanceCashBoard } from "../settlement-batch/FinanceiroAtalhos";
import { canOpenBatch, canSettle, titleLabel } from "../settlement-batch/settlement-batch.logic";
import { formatBRL } from "../titles/financial-titles.adapter";
import type { FinancialTitle } from "../titles/financial-titles.types";
import { useLastPage } from "../useLastPage";
import { useServerRead, type ServerRead } from "../useServerRead";
import { EmptyRows, LoadFailed, LoadingRows, plural } from "../yard-stamps/YardStampsParts";
import { FleetCardModal } from "./FleetCardModal";
import {
  fleetCardError, fleetCardName, formatInvoiceDay, listFleetCardInvoices, listFleetCards, listInvoiceTitles, saveFleetCard,
  type FleetCard, type FleetCardInvoice, type FleetCardInvoicePage, type FleetCardInvoiceStatus,
} from "./fleet-cards.service";

// B-FROTA-INTERLIGADA F3 — Cartões da frota (`/finance?aba=cartoes-da-frota`): as faturas por cartão, vencimento e pátio, e o
// cadastro dos cartões. Tela-modelo: `accounts/AccountsPage.tsx`. Valores e quantidades vêm do servidor. A fatura é paga pela
// baixa agrupada do Financeiro; quem cadastra cartão é quem administra contas e vê a empresa inteira (o servidor diz).

const SUBTITLE = "Faturas do combustível comprado no cartão e os cartões da frota.";
const cents = (value: number) => formatBRL(value / 100);

const STATUSES = [
  { status: "open", label: "Em aberto", one: "A vencer", icon: ReceiptText, color: "var(--ps-link)", bg: "var(--ps-superficie-2)", text: "var(--ps-texto)" },
  { status: "overdue", label: "Vencidas", one: "Vencida", icon: AlertTriangle, color: "var(--ps-perigo)", bg: "var(--ps-perigo-fundo)", text: "var(--ps-perigo)" },
  { status: "paid", label: "Pagas", one: "Paga", icon: CheckCircle2, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)", text: "var(--ps-ok)" },
] as const satisfies readonly { readonly status: FleetCardInvoiceStatus; readonly [key: string]: unknown }[];

export function canOpenFleetCards(permissions: readonly string[]): boolean {
  const { permission, read } = FINANCE_TITLE_SCREENS.payable;
  return permissions.includes(permission) && (permissions.includes("financial_titles:read") || permissions.includes(read));
}

export function FleetCardsPage() {
  const { permissions } = usePermissions();
  const { session } = useAuth();
  const { context } = useFinanceApiContext();
  if (!canOpenFleetCards(permissions)) return <Forbidden />;
  return <FleetCardsContent key={`${context.tenantId}|${session?.user.id}`} />;
}

function Forbidden() {
  return (
    <div className="sem-patio">
      <PageHeader kicker="FINANCEIRO" title="Cartões da frota" subtitle={SUBTITLE} actions={<BackLink />} />
      <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui as contas a pagar desta organização. Fale com o administrador." />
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

function FleetCardsContent() {
  const { can } = usePermissions();
  const { context } = useFinanceApiContext();
  const [view, setView] = useState<"faturas" | "cartoes">("faturas");
  const [filters, setFilters] = useState<{ readonly status?: FleetCardInvoiceStatus; readonly fleetCardId?: string }>({});
  const [page, setPage] = useState({ size: 20, offset: 0 });
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<{ readonly card?: FleetCard } | null>(null);
  const [paying, setPaying] = useState<{ readonly invoice: FleetCardInvoice; readonly titles: readonly FinancialTitle[] } | null>(null);

  const cards = useServerRead("cartoes", () => listFleetCards(context));
  const invoices = useServerRead(JSON.stringify([filters, page]), () => listFleetCardInvoices(context, { ...filters, limit: page.size, offset: page.offset }));
  const pastEnd = useLastPage(page, invoices.data?.pagination.total, setPage);
  // Muda a cada baixa: o detalhe aberto relê as contas da fatura.
  const [paidCount, setPaidCount] = useState(0);
  const refreshAll = async () => {
    await Promise.all([cards.refresh(), invoices.refresh()]);
  };
  useAutoRefresh(refreshAll);

  if (cards.status === "forbidden" || invoices.status === "forbidden") return <Forbidden />;

  const show = (next: "faturas" | "cartoes", patch: typeof filters = {}) => {
    setView(next);
    setFilters((current) => ({ ...current, ...patch }));
    setPage((current) => ({ ...current, offset: 0 }));
    setOpen(null);
    setNotice(null);
  };
  const toggleRow = (key: string) => setOpen((current) => (current === key ? null : key));
  const saved = (text: string) => {
    setForm(null);
    setNotice(text);
    void refreshAll();
  };

  const canManage = cards.data?.canManage === true;
  const canCreate = canManage && can("financial_accounts:create");
  const canUpdate = canManage && can("financial_accounts:update");
  const summary = invoices.data?.summary;
  const waiting = (status: ServerRead<unknown>["status"]) => (status === "loading" ? "…" : "Indisponível");
  const chosen = cards.data?.items.find((card) => card.id === filters.fleetCardId);

  const chips: FilterChipItem[] = [];
  const chosenStatus = STATUSES.find(({ status }) => status === filters.status);
  if (chosenStatus) chips.push({ key: "situacao", label: chosenStatus.label, clearLabel: "Limpar a situação", onClear: () => show("faturas", { status: undefined }) });
  if (filters.fleetCardId) chips.push({ key: "cartao", label: chosen ? fleetCardName(chosen) : "Cartão escolhido", clearLabel: "Limpar o cartão", onClear: () => show("faturas", { fleetCardId: undefined }) });

  return (
    <div className="sem-patio">
      <PageHeader
        kicker="FINANCEIRO"
        title="Cartões da frota"
        subtitle={SUBTITLE}
        actions={
          <>
            <BackLink />
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => setForm({})}>
                <Plus size={15} aria-hidden="true" />
                Novo cartão
              </button>
            ) : null}
          </>
        }
      />
      {invoices.stale || cards.stale ? <StaleDataBanner lastUpdatedAt={invoices.lastUpdatedAt} onRetry={() => void refreshAll()} /> : null}
      {notice ? <div role="status" className="pat-banner pat-banner--info">{notice}</div> : null}
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={invoices.status === "loading" ? true : undefined}>
        {STATUSES.map(({ status, label, icon, color, bg }) => {
          const value = summary ? cents(summary[status].cents) : waiting(invoices.status);
          const hint = summary ? plural(summary[status].invoices, "fatura", "faturas") : undefined;
          const pressed = view === "faturas" && filters.status === status;
          return (
            <KpiStatCard
              key={status}
              icon={icon}
              iconColor={color}
              iconBg={bg}
              value={value}
              label={label}
              hint={hint}
              pressed={pressed}
              onClick={() => show("faturas", { status: pressed ? undefined : status })}
              ariaLabel={`${label}: ${value}${hint ? `, ${hint}` : ""} — filtrar as faturas`}
            />
          );
        })}
        <KpiStatCard
          icon={CreditCard}
          iconColor="var(--ps-link)"
          iconBg="var(--ps-superficie-2)"
          value={cards.data ? cards.data.items.filter((card) => card.isActive).length.toLocaleString("pt-BR") : waiting(cards.status)}
          label="Cartões"
          hint="ativos"
          pressed={view === "cartoes"}
          onClick={() => show(view === "cartoes" ? "faturas" : "cartoes")}
          ariaLabel="Cartões ativos — ver o cadastro"
        />
      </div>
      <section className="financeiro-bc__panel" aria-label={view === "faturas" ? "Faturas" : "Cartões"}>
        <div className="financeiro-bc__toolbar">
          <div className="pat-os-tabs" role="group" aria-label="O que mostrar">
            {([["faturas", "Faturas"], ["cartoes", "Cartões"]] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={view === key} className={view === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => show(key)}>
                {label}
              </button>
            ))}
          </div>
          {view === "faturas" && cards.data && cards.data.items.length > 0 ? (
            <select className="ui-input sem-patio__account" aria-label="Cartão" value={filters.fleetCardId ?? ""} onChange={(event) => show("faturas", { fleetCardId: event.target.value || undefined })}>
              <option value="">Todos os cartões</option>
              {cards.data.items.map((card) => <option key={card.id} value={card.id}>{fleetCardName(card)}</option>)}
            </select>
          ) : null}
        </div>
        {view === "faturas" ? (
          <>
            {chips.length > 0 ? <FilterChips items={chips} /> : null}
            <InvoiceList
              read={invoices}
              waiting={pastEnd}
              filtered={chips.length > 0}
              open={open}
              onOpen={toggleRow}
              onRetry={() => void refreshAll()}
              version={paidCount}
              onPay={(invoice, titles) => setPaying({ invoice, titles })}
              page={page}
              onPage={(next) => {
                setOpen(null);
                setPage(next);
              }}
            />
          </>
        ) : (
          <CardList
            read={cards}
            open={open}
            onOpen={toggleRow}
            onRetry={() => void cards.refresh()}
            canUpdate={canUpdate}
            onEdit={(card) => setForm({ card })}
            onInvoices={(card) => show("faturas", { fleetCardId: card.id, status: undefined })}
            onSaved={saved}
          />
        )}
      </section>
      {form ? (
        <FleetCardModal
          key={form.card?.id ?? "novo"}
          editing={form.card}
          onClose={() => setForm(null)}
          onSave={(input) => saveFleetCard(context, form.card?.id ?? null, input)}
          onSaved={(card) => saved(`Cartão ${card.label} ${form.card ? "atualizado" : "cadastrado"}.`)}
        />
      ) : null}
      {paying ? (
        <InvoicePayment
          key={`${paying.invoice.fleetCardId}|${paying.invoice.dueDate}|${paying.invoice.yardId ?? ""}`}
          invoice={paying.invoice}
          titles={paying.titles}
          onChanged={() => {
            setPaidCount((count) => count + 1);
            void refreshAll();
            void listInvoiceTitles(context, paying.invoice).then(
              (titles) => setPaying((current) => (current?.invoice === paying.invoice ? { ...current, titles } : current)),
              () => undefined,
            );
          }}
          onClose={() => setPaying(null)}
        />
      ) : null}
    </div>
  );
}

const invoiceKey = (invoice: FleetCardInvoice) => `${invoice.fleetCardId}|${invoice.dueDate}|${invoice.yardId ?? ""}`;
type Page = { readonly size: number; readonly offset: number };

const INVOICE_COLUMNS: readonly DenseColumn<FleetCardInvoice>[] = [
  { key: "card", header: "CARTÃO", render: (row) => <b>{fleetCardName({ label: row.cardLabel, lastDigits: row.lastDigits })}</b> },
  { key: "yard", header: "PÁTIO", width: "20%", render: (row) => row.yardName ?? "Sem pátio" },
  { key: "due", header: "VENCIMENTO", width: "14%", tabular: true, render: (row) => formatInvoiceDay(row.dueDate) },
  { key: "purchases", header: "COMPRAS", width: "11%", align: "right", tabular: true, render: (row) => row.purchases.toLocaleString("pt-BR") },
  { key: "status", header: "SITUAÇÃO", width: "13%", render: (row) => <InvoiceStatus status={row.status} /> },
  { key: "total", header: "VALOR", width: "15%", align: "right", tabular: true, render: (row) => <b>{cents(row.totalCents)}</b> },
];

function InvoiceStatus({ status }: { readonly status: FleetCardInvoiceStatus }) {
  const { one, color, bg, text } = STATUSES.find((entry) => entry.status === status)!;
  return <StatusPill sm label={one} bg={bg} fg={text} dot={color} />;
}

function InvoiceList({ read, waiting, filtered, open, onOpen, onRetry, version, onPay, page, onPage }: {
  readonly read: ServerRead<FleetCardInvoicePage>;
  readonly waiting: boolean;
  readonly filtered: boolean;
  readonly open: string | null;
  readonly onOpen: (key: string) => void;
  readonly onRetry: () => void;
  readonly version: number;
  readonly onPay: (invoice: FleetCardInvoice, titles: readonly FinancialTitle[]) => void;
  readonly page: Page;
  readonly onPage: (page: Page) => void;
}) {
  const { data } = read;
  if (read.status === "loading" || waiting) return <LoadingRows />;
  if (read.status === "error" || !data) return <LoadFailed what="as faturas" onRetry={onRetry} />;
  if (data.items.length === 0) {
    return <EmptyRows>{filtered ? "Nenhuma fatura para este filtro." : "Nenhuma compra no cartão da frota ainda. Ao registrar o abastecimento, escolha a forma de pagamento “Cartão da frota”."}</EmptyRows>;
  }
  const { total } = data.pagination;
  return (
    <>
      <div className="sem-patio__scroll">
        <DenseTable
          columns={INVOICE_COLUMNS}
          rows={data.items}
          keyForRow={invoiceKey}
          sort={null}
          onSort={() => undefined}
          onRowClick={(row) => onOpen(invoiceKey(row))}
          expandedKey={open}
          renderDetail={(row) => <InvoiceDetail invoice={row} version={version} onPay={onPay} />}
          cellTitle={(row, key) => (key === "card" ? fleetCardName({ label: row.cardLabel, lastDigits: row.lastDigits }) : key === "yard" ? (row.yardName ?? undefined) : undefined)}
        />
      </div>
      <TablePager
        pageSize={page.size}
        onPageSize={(size) => onPage({ size, offset: 0 })}
        rangeLabel={`${page.offset + 1}–${page.offset + data.items.length} de ${total}`}
        onPrev={() => onPage({ ...page, offset: Math.max(0, page.offset - page.size) })}
        onNext={() => onPage({ ...page, offset: page.offset + page.size })}
        canPrev={page.offset > 0}
        canNext={page.offset + data.items.length < total}
      />
    </>
  );
}

const TITLE_COLUMNS: readonly DenseColumn<FinancialTitle>[] = [
  { key: "title", header: "CONTA", render: titleLabel },
  { key: "amount", header: "VALOR", width: "22%", align: "right", tabular: true, render: (title) => formatBRL(title.amount) },
  { key: "open", header: "FALTA PAGAR", width: "22%", align: "right", tabular: true, render: (title) => formatBRL(title.openBalance) },
];

/** As contas da fatura e o pagamento. A baixa agrupada junta contas de um pátio só: conta sem pátio se paga em Contas a pagar. */
function InvoiceDetail({ invoice, version, onPay }: { readonly invoice: FleetCardInvoice; readonly version: number; readonly onPay: (invoice: FleetCardInvoice, titles: readonly FinancialTitle[]) => void }) {
  const { can, permissions } = usePermissions();
  const { context } = useFinanceApiContext();
  const titles = useServerRead(`${invoiceKey(invoice)}|${version}`, () => listInvoiceTitles(context, invoice));
  const canPay = canOpenBatch(payableOnly(permissions), "payable") && can("financial_accounts:read");
  if (titles.status === "loading") return <LoadingRows />;
  if (!titles.data) return <LoadFailed what="as contas desta fatura" onRetry={() => void titles.refresh()} />;
  const items = titles.data;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Cartão">{fleetCardName({ label: invoice.cardLabel, lastDigits: invoice.lastDigits })}</DetailProp>
          <DetailProp label="Operadora">{invoice.operatorName}</DetailProp>
          <DetailProp label="Pátio">{invoice.yardName ?? "Sem pátio"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Vencimento">{formatInvoiceDay(invoice.dueDate)}</DetailProp>
          <DetailProp label="Valor da fatura">{cents(invoice.totalCents)}</DetailProp>
          <DetailProp label="Falta pagar">{cents(invoice.openCents)}</DetailProp>
        </div>
      </div>
      <div className="baixa-agrupada__lista">
        <DenseTable columns={TITLE_COLUMNS} rows={items} keyForRow={(title) => title.id} sort={null} onSort={() => undefined} cellTitle={(title, key) => (key === "title" ? titleLabel(title) : undefined)} />
      </div>
      {invoice.openCents > 0 && canPay ? (
        <div className="pat-ab-detail-actions">
          {invoice.yardId ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => onPay(invoice, items)}>
              Pagar fatura
            </button>
          ) : (
            <>
              <span>Estas contas não têm pátio e são pagas uma a uma.</span>
              <Link className="pat-btn pat-btn--primary" to="/finance?aba=pag&origem=frota">Ir a Contas a pagar</Link>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

const payableOnly = (permissions: readonly string[]) => ({ permissions, directionForbidden: { receivable: true, payable: false } });
const settledList = (items: readonly FinancialTitle[]) => ({
  items, loading: false, source: "api", total: items.length, hasMore: false, loadingMore: false, loadMore: async () => undefined,
});
const NO_TITLES = settledList([]);

/** A baixa agrupada do Financeiro, aberta só com as contas da fatura já marcadas. */
function InvoicePayment({ invoice, titles, onChanged, onClose }: {
  readonly invoice: FleetCardInvoice;
  readonly titles: readonly FinancialTitle[];
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const navigate = useNavigate();
  const { can, permissions } = usePermissions();
  const accounts = useFinancialAccounts({ enabled: true });
  const history = useFinancialCategories({ enabled: can("financial_categories:read") });
  const cashBoard = useFinanceCashBoard(accounts.context, canAccessYardCash(permissions));
  const actions = useFinanceActions(accounts.context);
  return (
    <BaixaAgrupadaModal
      context={accounts.context}
      accounts={accounts.items}
      history={history}
      lists={{ receivable: NO_TITLES, payable: settledList(titles) }}
      access={payableOnly(permissions)}
      listsFiltered={false}
      preset={{
        direction: "payable",
        yardId: invoice.yardId ?? "",
        titleIds: titles.filter(canSettle).map((title) => title.id),
        note: `Fatura ${fleetCardName({ label: invoice.cardLabel, lastDigits: invoice.lastDigits })}, vencimento ${formatInvoiceDay(invoice.dueDate)}. Só as contas dela aparecem aqui.`,
      }}
      cashBoard={cashBoard}
      onCash={(yardId) => navigate(yardId ? `${YARD_CASH_PATH}?patio=${encodeURIComponent(yardId)}` : YARD_CASH_PATH)}
      reverseEntry={can("financial_entries:reverse") ? actions.reverseEntry : undefined}
      onChanged={onChanged}
      onClose={onClose}
    />
  );
}

const CARD_COLUMNS: readonly DenseColumn<FleetCard>[] = [
  { key: "label", header: "APELIDO", render: (card) => <b>{card.label}</b> },
  { key: "operator", header: "OPERADORA", width: "24%", render: (card) => card.operatorName },
  { key: "digits", header: "FINAL", width: "10%", tabular: true, render: (card) => card.lastDigits ?? "—" },
  { key: "closing", header: "FECHA", width: "11%", tabular: true, render: (card) => `Dia ${card.closingDay}` },
  { key: "due", header: "VENCE", width: "11%", tabular: true, render: (card) => `Dia ${card.dueDay}` },
  { key: "status", header: "SITUAÇÃO", width: "14%", render: (card) => <ActivePill active={card.isActive} label={card.isActive ? "Ativo" : "Desativado"} /> },
];

function CardList({ read, open, onOpen, onRetry, canUpdate, onEdit, onInvoices, onSaved }: {
  readonly read: ServerRead<{ readonly items: readonly FleetCard[] }>;
  readonly open: string | null;
  readonly onOpen: (key: string) => void;
  readonly onRetry: () => void;
  readonly canUpdate: boolean;
  readonly onEdit: (card: FleetCard) => void;
  readonly onInvoices: (card: FleetCard) => void;
  readonly onSaved: (notice: string) => void;
}) {
  if (read.status === "loading") return <LoadingRows />;
  if (read.status === "error" || !read.data) return <LoadFailed what="os cartões" onRetry={onRetry} />;
  if (read.data.items.length === 0) return <EmptyRows>Nenhum cartão da frota cadastrado ainda.</EmptyRows>;
  return (
    <div className="sem-patio__scroll">
      <DenseTable
        columns={CARD_COLUMNS}
        rows={read.data.items}
        keyForRow={(card) => card.id}
        sort={null}
        onSort={() => undefined}
        onRowClick={(card) => onOpen(card.id)}
        expandedKey={open}
        renderDetail={(card) => <CardDetail card={card} canUpdate={canUpdate} onEdit={onEdit} onInvoices={onInvoices} onSaved={onSaved} />}
        cellTitle={(card, key) => (key === "label" ? card.label : key === "operator" ? card.operatorName : undefined)}
      />
    </div>
  );
}

function CardDetail({ card, canUpdate, onEdit, onInvoices, onSaved }: {
  readonly card: FleetCard;
  readonly canUpdate: boolean;
  readonly onEdit: (card: FleetCard) => void;
  readonly onInvoices: (card: FleetCard) => void;
  readonly onSaved: (notice: string) => void;
}) {
  const { context } = useFinanceApiContext();
  const [step, setStep] = useState<"idle" | "confirm" | "sending">("idle");
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);

  async function toggleActive() {
    if (sending.current) return;
    sending.current = true;
    setStep("sending");
    setError(null);
    try {
      await saveFleetCard(context, card.id, { is_active: !card.isActive });
      onSaved(card.isActive ? `Cartão ${card.label} desativado. As faturas dele continuam na lista.` : `Cartão ${card.label} reativado.`);
    } catch (caught) {
      setError(fleetCardError(caught).message);
    } finally {
      setStep("idle");
      sending.current = false;
    }
  }

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Apelido">{card.label}</DetailProp>
          <DetailProp label="Operadora">{card.operatorName}</DetailProp>
          <DetailProp label="Dígitos finais">{card.lastDigits ?? "Não informados"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Fecha">{`Dia ${card.closingDay}`}</DetailProp>
          <DetailProp label="Vence">{`Dia ${card.dueDay}`}</DetailProp>
          <DetailProp label="Situação">{card.isActive ? "Ativo" : "Desativado"}</DetailProp>
        </div>
      </div>
      {error ? <div className="ui-alert ui-alert--danger" role="alert">{error}</div> : null}
      <div className="pat-ab-detail-actions">
        {step === "idle" ? (
          <>
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => onInvoices(card)}>Ver faturas</button>
            {canUpdate ? (
              <>
                <button type="button" className="pat-btn" onClick={() => onEdit(card)}>Editar</button>
                <button type="button" className="pat-btn" onClick={() => (card.isActive ? setStep("confirm") : void toggleActive())}>
                  {card.isActive ? "Desativar" : "Reativar"}
                </button>
              </>
            ) : null}
          </>
        ) : (
          <>
            <span>{card.isActive ? `Desativar ${card.label}? Ele deixa de aparecer nos abastecimentos novos.` : "Reativando…"}</span>
            {card.isActive ? (
              <>
                <button type="button" className="pat-btn pat-btn--primary" disabled={step === "sending"} onClick={() => void toggleActive()}>
                  {step === "sending" ? "Desativando…" : "Confirmar desativação"}
                </button>
                <button type="button" className="pat-btn" disabled={step === "sending"} onClick={() => setStep("idle")}>Manter</button>
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
