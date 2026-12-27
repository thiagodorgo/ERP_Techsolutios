import { Ban, ClipboardCheck, Eye, Pencil, Plus, Share2 } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp } from "../../../../components/patterns/DetailProp";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ServiceQuoteApproveDialog } from "../components/ServiceQuoteApproveDialog";
import { ServiceQuoteFormModal } from "../components/ServiceQuoteFormModal";
import {
  filterServiceQuotes,
  formatMoney,
  formatQuantity,
  formatQuotePlace,
  getServiceQuotePriceSourceLabel,
  getServiceQuoteStatusLabel,
  getServiceQuoteStatusTone,
  shortRef,
} from "../service-quotes.adapter";
import { shareServiceQuote, voidServiceQuote } from "../service-quotes.service";
import { ApiError } from "../../../../services/api/client";
import type { ServiceQuoteRow, ServiceQuoteStatus, ServiceQuotesFilters } from "../service-quotes.types";
import { missingFieldsMessage } from "../service-quote-approve.model";
import { useServiceQuotes } from "../useServiceQuotes";
import { useServiceQuoteReferences, useWorkOrderCodes } from "../useServiceQuoteReferences";

const STABLE_FILTERS: ServiceQuotesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

type QuoteStatusFilter = "all" | ServiceQuoteStatus;

const STATUS_TABS: readonly { value: QuoteStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "draft", label: "Rascunho" },
  { value: "approved", label: "Aprovado" },
  { value: "rejected", label: "Recusado" },
  { value: "void", label: "Anulado" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
// A linha da lista tem altura de linha de 40 px; o selo precisa da dele.
const chipsStyle: CSSProperties = { lineHeight: 1.2 };
const noteStyle: CSSProperties = { margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
// Colunas que quebram antes de espremer o valor na tela estreita.
const detailGridStyle: CSSProperties = { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))" };
const touchTarget: CSSProperties = { minHeight: 44 };
const monoStyle: CSSProperties = { fontFamily: "var(--font-mono, monospace)", fontSize: "var(--text-xs)" };
const moneyStyle: CSSProperties = { fontVariantNumeric: "tabular-nums", fontWeight: 600 };

// Erros do backend viram mensagem clara (o cliente só expõe o status, não o código do corpo — §2.8).
function messageForQuoteError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 422) return "Não foi possível concluir: o orçamento pode estar vencido ou sem itens.";
    if (err.status === 409) return "O orçamento já foi aprovado ou não está em situação aprovável.";
    if (err.status === 404) return "Orçamento não encontrado.";
    return err.safeMessage;
  }
  return err instanceof Error ? err.message : fallback;
}

// B-SAN3-08 (acabamento, §11.2) — o aviso de sucesso não imprime o identificador cru da OS: diz o que aconteceu e
// oferece o link "abrir OS". Exportado para o teste do aviso (`tests/service-quotes.smoke.test.tsx`).
export type ActionNotice = { readonly text: string; readonly workOrderId: string | null };

export function approvedNoticeFor(result: { readonly workOrderId: string | null }): ActionNotice {
  return { text: "Orçamento aprovado. A ordem de serviço foi criada.", workOrderId: result.workOrderId };
}

export function ActionNoticeBody({ notice }: { readonly notice: ActionNotice }) {
  return (
    <>
      {notice.text}
      {notice.workOrderId ? (
        <>
          {" "}
          <a href={`/work-orders/${encodeURIComponent(notice.workOrderId)}`}>abrir OS</a>
        </>
      ) : null}
    </>
  );
}

export function OrcamentosPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const { items, pagination, loading, error, refresh } = useServiceQuotes(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const references = useServiceQuoteReferences();

  const [modalOpen, setModalOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<QuoteStatusFilter>("all");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNoticeState] = useState<ActionNotice | null>(null);
  const [approving, setApproving] = useState<ServiceQuoteRow | null>(null);
  const [completing, setCompleting] = useState<ServiceQuoteRow | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // O aviso pode levar o link da OS criada (B-SAN3-08); os outros avisos são só texto.
  const setActionNotice = (text: string | null, workOrderId: string | null = null) =>
    setActionNoticeState(text ? { text, workOrderId } : null);

  // Cada ato pede a permissão EXATA da rota do servidor, sem o atalho de plataforma de `can`.
  const canCreate = permissions.includes("service_quotes:create");
  const canUpdate = permissions.includes("service_quotes:update");
  const canApprove = permissions.includes("service_quotes:approve");

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const { ask: askWorkOrderCodes, codeOf } = useWorkOrderCodes(context);

  const visibleItems = useMemo(
    () => (statusFilter === "all" ? items : items.filter((quote) => quote.status === statusFilter)),
    [items, statusFilter],
  );

  async function voidQuote(quote: ServiceQuoteRow) {
    setActionError(null);
    setActionNotice(null);
    try {
      await voidServiceQuote(context, quote.id);
      setActionNotice("Orçamento anulado.");
      void refresh();
    } catch (actionErr) {
      setActionError(messageForQuoteError(actionErr, "Não foi possível anular o orçamento."));
    }
  }

  // Uma janela por vez: decidir (`approving`) ou completar os dados (`completing`). O desfecho volta pelos callbacks.
  function openQuote(quote: ServiceQuoteRow, gesture: "decide" | "complete") {
    setActionError(null);
    setActionNotice(null);
    setApproving(gesture === "decide" ? quote : null);
    setCompleting(gesture === "complete" ? quote : null);
  }

  function closeQuote(text: string | null, workOrderId: string | null = null) {
    setApproving(null);
    setCompleting(null);
    setActionNotice(text, workOrderId);
    void refresh(true);
  }

  // Completou os dados: quem decide segue direto para a aprovação.
  function quoteCompleted(saved: ServiceQuoteRow | null) {
    closeQuote("Dados do orçamento salvos.");
    if (saved && canApprove) openQuote(saved, "decide");
  }

  // Ω3F-4c — compartilha o orçamento: devolve o link (sharePath) para copiar.
  async function shareQuote(quote: ServiceQuoteRow) {
    setActionError(null);
    setActionNotice(null);
    try {
      const result = await shareServiceQuote(context, quote.id);
      if (result.sharePath) {
        if (typeof navigator !== "undefined" && navigator.clipboard) void navigator.clipboard.writeText(result.sharePath);
        setActionNotice(`Link de compartilhamento: ${result.sharePath}`);
      } else {
        setActionError("O orçamento não retornou um link de compartilhamento.");
      }
    } catch (actionErr) {
      setActionError(messageForQuoteError(actionErr, "Não foi possível compartilhar o orçamento."));
    }
  }

  // Resolve o RÓTULO humano (nome do serviço/cliente, número da OS). A OS nunca mostra o identificador interno: enquanto o
  // número não chega, reticências; sem ele, "Indisponível".
  const serviceName = (quote: ServiceQuoteRow) => references.serviceLabelById.get(quote.serviceCatalogId);
  const customerName = (quote: ServiceQuoteRow) => (quote.customerId ? references.customerLabelById.get(quote.customerId) : undefined);
  const workOrderCode = (quote: ServiceQuoteRow) => (quote.workOrderId ? references.workOrderLabelById.get(quote.workOrderId) ?? codeOf(quote.workOrderId) ?? undefined : undefined);

  const columns: DenseColumn<ServiceQuoteRow>[] = [
    {
      key: "workOrderId",
      header: "OS",
      sortable: true,
      width: "12%",
      sortValue: (quote) => workOrderCode(quote) ?? "",
      render: (quote) =>
        quote.workOrderId ? (
          workOrderCode(quote) ?? <span style={mutedStyle}>{codeOf(quote.workOrderId) === null ? "Indisponível" : "…"}</span>
        ) : (
          <span style={mutedStyle}>Avulso</span>
        ),
    },
    {
      key: "serviceCatalogId",
      header: "Serviço",
      sortable: true,
      sortValue: (quote) => serviceName(quote) ?? quote.serviceCatalogId,
      render: (quote) => (
        <span>
          {serviceName(quote) ?? <span style={monoStyle}>{shortRef(quote.serviceCatalogId)}</span>}
        </span>
      ),
    },
    {
      key: "customerId",
      header: "Cliente",
      sortable: true,
      sortValue: (quote) => customerName(quote) ?? quote.ownerName ?? "",
      render: (quote) =>
        quote.customerId ? (
          <span>{customerName(quote) ?? shortRef(quote.customerId)}</span>
        ) : (
          (quote.ownerName ?? <span style={mutedStyle}>Sem cliente</span>)
        ),
    },
    {
      key: "vehiclePlate",
      header: "Placa",
      sortable: true,
      width: "12%",
      sortValue: (quote) => quote.vehiclePlate ?? "",
      render: (quote) => quote.vehiclePlate ?? <span style={mutedStyle}>Sem placa</span>,
    },
    {
      key: "frozenTotal",
      header: "Total",
      sortable: true,
      width: "15%",
      tabular: true,
      sortValue: (quote) => quote.frozenTotal,
      render: (quote) => <span style={moneyStyle}>{formatMoney(quote.frozenTotal, quote.frozenCurrency)}</span>,
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: "24%",
      sortValue: (quote) => getServiceQuoteStatusLabel(quote.status),
      render: (quote) => (
        <span style={chipsStyle}>
          {isIncomplete(quote) ? <><Chip tone="warning">Faltam dados</Chip> </> : null}
          <Chip tone={getServiceQuoteStatusTone(quote.status)}>{getServiceQuoteStatusLabel(quote.status)}</Chip>
        </span>
      ),
    },
  ];

  const cellTitle = (quote: ServiceQuoteRow, key: string) => {
    if (key === "serviceCatalogId") return serviceName(quote);
    if (key === "customerId") return customerName(quote) ?? quote.ownerName ?? undefined;
    if (key === "workOrderId") return workOrderCode(quote) ?? (quote.workOrderId && codeOf(quote.workOrderId) === null ? "O número desta OS não está disponível para você" : undefined);
    if (key === "status" && isIncomplete(quote)) return `${getServiceQuoteStatusLabel(quote.status)}. ${missingFieldsMessage(quote.missingFields)}`;
    return undefined;
  };

  // Busca casa os RÓTULOS resolvidos (nome do serviço/cliente, código da OS), não só o UUID.
  const filterWithLabels = useCallback(
    (its: readonly ServiceQuoteRow[], f: { search: string; isActive: ServiceQuotesFilters["isActive"] }) =>
      filterServiceQuotes(its, f, (q) => [
        q.serviceCatalogId ? references.serviceLabelById.get(q.serviceCatalogId) : undefined,
        q.customerId ? references.customerLabelById.get(q.customerId) : undefined,
        q.workOrderId ? references.workOrderLabelById.get(q.workOrderId) ?? codeOf(q.workOrderId) ?? undefined : undefined,
        q.vehiclePlate,
        q.ownerName,
        q.number,
      ]),
    [references, codeOf],
  );

  const dense = useDenseList<ServiceQuoteRow>({ items: visibleItems, columns, filter: filterWithLabels, defaultSort: { key: "frozenTotal", dir: "desc" } });

  // Só as linhas à vista, e só o que a lista de OS não trouxe.
  const { workOrderLabelById, loading: referencesLoading } = references;
  useEffect(() => {
    if (referencesLoading) return;
    askWorkOrderCodes(dense.visibleItems.flatMap((quote) => (quote.workOrderId && !workOrderLabelById.has(quote.workOrderId) ? [quote.workOrderId] : [])));
  }, [askWorkOrderCodes, dense.visibleItems, referencesLoading, workOrderLabelById]);

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Operação</span>
          <h1>Orçamentos</h1>
          <p>Preço congelado a partir da Tarifa vigente — OS, serviço, valor, quantidade, total e situação.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por OS, serviço, cliente, placa ou situação…" />
          {canCreate ? (
            <Button type="button" onClick={() => setModalOpen(true)}>
              <Plus size={16} aria-hidden /> Novo orçamento
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar os orçamentos" tone="warning">
          {error}
        </Alert>
      ) : null}

      {actionError ? (
        <Alert title="Não foi possível concluir a ação" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      {actionNotice ? (
        <Alert title="Ação concluída" tone="info">
          <ActionNoticeBody notice={actionNotice} />
        </Alert>
      ) : null}

      <div style={filterRowStyle}>
        <span style={filterLabelStyle}>Situação</span>
        {STATUS_TABS.map((tab) => (
          <Button
            key={tab.value}
            type="button"
            size="sm"
            variant={statusFilter === tab.value ? "primary" : "ghost"}
            aria-pressed={statusFilter === tab.value}
            onClick={() => setStatusFilter(tab.value)}
          >
            {tab.label}
          </Button>
        ))}
      </div>

      <Card
        title="Orçamentos"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {pagination.total > items.length ? ` · janela: primeiros ${items.length} de ${pagination.total}` : ""}
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && !error && dense.total === 0 ? (
          <EmptyState
            title="Nenhum orçamento encontrado"
            detail={
              dense.hasActiveFilters || statusFilter !== "all"
                ? "Ajuste a busca ou a situação para encontrar orçamentos."
                : "Crie o primeiro orçamento para congelar o preço de um serviço."
            }
          />
        ) : null}

        {!error && dense.total > 0 ? (
          <>
            <div className="reboques-table-scroll">
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(quote) => quote.id}
                columns={columns}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={(quote) => setExpandedId((current) => (current === quote.id ? null : quote.id))}
                expandedKey={expandedId}
                cellTitle={cellTitle}
                renderDetail={(quote) => (
                  <QuoteDetail
                    quote={quote}
                    canApprove={canApprove}
                    canUpdate={canUpdate}
                    onOpen={(gesture) => openQuote(quote, gesture)}
                    onShare={() => void shareQuote(quote)}
                    onVoid={() => void voidQuote(quote)}
                  />
                )}
              />
            </div>
            <DenseListPagination
              page={dense.page}
              pageSize={dense.pageSize}
              pageSizeOptions={dense.pageSizeOptions}
              total={dense.total}
              totalPages={dense.totalPages}
              pageStart={dense.pageStart}
              pageEnd={dense.pageEnd}
              onPageChange={dense.setPage}
              onPageSizeChange={dense.setPageSize}
            />
          </>
        ) : null}
      </Card>

      {modalOpen ? (
        <ServiceQuoteFormModal
          context={context}
          services={references.services}
          customers={references.customers}
          workOrders={references.workOrders}
          onClose={() => setModalOpen(false)}
          onSaved={() => {
            setModalOpen(false);
            closeQuote("Orçamento criado.");
          }}
        />
      ) : null}

      {completing ? (
        <ServiceQuoteFormModal
          key={completing.id}
          context={context}
          quote={completing}
          services={references.services}
          customers={references.customers}
          workOrders={references.workOrders}
          onClose={() => setCompleting(null)}
          onSaved={quoteCompleted}
          onStale={closeQuote}
        />
      ) : null}

      {approving ? (
        <ServiceQuoteApproveDialog
          key={approving.id}
          context={context}
          quote={approving}
          canDecide={canApprove}
          canEdit={canUpdate}
          serviceName={serviceName(approving)}
          workOrderLabel={workOrderCode(approving)}
          onApproved={(workOrderId) => {
            const notice = approvedNoticeFor({ workOrderId });
            closeQuote(notice.text, notice.workOrderId);
          }}
          onRejected={() => closeQuote("Orçamento recusado.")}
          onComplete={(quote) => openQuote(quote, "complete")}
          onStale={closeQuote}
          onClose={() => setApproving(null)}
        />
      ) : null}
    </section>
  );
}

const isIncomplete = (quote: ServiceQuoteRow) => quote.status === "draft" && quote.missingFields.length > 0;

// O detalhe aberto abaixo da linha: as propriedades e TODAS as ações (a linha não tem botão).
function QuoteDetail({
  quote,
  canApprove,
  canUpdate,
  onOpen,
  onShare,
  onVoid,
}: {
  readonly quote: ServiceQuoteRow;
  readonly canApprove: boolean;
  readonly canUpdate: boolean;
  readonly onOpen: (gesture: "decide" | "complete") => void;
  readonly onShare: () => void;
  readonly onVoid: () => void;
}) {
  const draft = quote.status === "draft";
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid" style={detailGridStyle}>
        <div className="pat-ab-detail-col">
          <DetailProp label="Número">{quote.number ?? "Orçamento sem número"}</DetailProp>
          <DetailProp label="Modelo">{quote.vehicleModel ?? "Não informado"}</DetailProp>
          <DetailProp label="Cor">{quote.vehicleColor ?? "Não informada"}</DetailProp>
          <DetailProp label="Proprietário">{quote.ownerName ?? "Não informado"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Origem">{formatQuotePlace(quote, "service")}</DetailProp>
          <DetailProp label="Destino">{formatQuotePlace(quote, "destination")}</DetailProp>
          {quote.status === "rejected" ? <DetailProp label="Motivo da recusa">{quote.rejectionReason ?? "Motivo não registrado"}</DetailProp> : null}
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor unitário">{formatMoney(quote.frozenUnitPrice, quote.frozenCurrency)}</DetailProp>
          <DetailProp label="Quantidade">{formatQuantity(quote.quantity)}</DetailProp>
          <DetailProp label="Origem do preço">{getServiceQuotePriceSourceLabel(quote.priceSource)}</DetailProp>
        </div>
      </div>
      {isIncomplete(quote) ? <p role="note" style={noteStyle}>{missingFieldsMessage(quote.missingFields)}</p> : null}
      <div className="pat-ab-detail-actions">
        {draft && canApprove ? (
          <Button type="button" size="sm" style={touchTarget} onClick={() => onOpen("decide")}>
            <ClipboardCheck size={14} aria-hidden /> Analisar
          </Button>
        ) : null}
        {isIncomplete(quote) && canUpdate ? (
          <Button type="button" size="sm" variant="secondary" style={touchTarget} onClick={() => onOpen("complete")}>
            <Pencil size={14} aria-hidden /> Completar dados
          </Button>
        ) : null}
        {!draft ? (
          <Button type="button" size="sm" variant="secondary" style={touchTarget} onClick={() => onOpen("decide")}>
            <Eye size={14} aria-hidden /> Ver
          </Button>
        ) : null}
        {canUpdate && quote.status !== "void" ? (
          <>
            <Button type="button" size="sm" variant="ghost" style={touchTarget} onClick={onShare}>
              <Share2 size={14} aria-hidden /> Compartilhar
            </Button>
            <Button type="button" size="sm" variant="ghost" style={touchTarget} onClick={onVoid}>
              <Ban size={14} aria-hidden /> Anular
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

export default OrcamentosPage;
