import { useDenseListPalette } from "../../../../components/dense-list/useDenseListPalette";
import { Ban, CheckCircle2, ClipboardCheck, Eye, FilePen, FileText, Pencil, Plus, Share2, XCircle } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useNarrowScreen } from "../../price-tables/useNarrowScreen";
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

// Situação: os cartões filtram por ela.
const STATUS_FILTER_LABEL: Record<ServiceQuoteStatus, string> = { draft: "Rascunho", approved: "Aprovados", rejected: "Recusados", void: "Anulados" };
// Na tela estreita a lista fica com serviço, total e situação; as demais propriedades continuam no detalhe.
const SECONDARY_COLUMNS = new Set(["workOrderId", "vehiclePlate", "customerId"]);
const MAX_SERVICE_BARS = 6;
// O cartão ligado fica marcado à vista (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };



// A linha da lista tem altura de linha de 40 px; o selo precisa da dele.


// Colunas que quebram antes de espremer o valor na tela estreita.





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
  const { items: fetched, pagination, source, refused, loading, error, refresh } = useServiceQuotes(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const references = useServiceQuoteReferences();
  const narrow = useNarrowScreen();
  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização.
  const scopeKey = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope: scopeKey });
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;
  const [serviceFilter, setServiceFilter] = useState<string | null>(null);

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

  // O servidor recusou a leitura: nada do que estava na tela fica, nem janelas nem avisos.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setModalOpen(false);
    setApproving(null);
    setCompleting(null);
    setActionError(null);
    setActionNoticeState(null);
  }, [refused]);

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
    () =>
      items.filter(
        (quote) => (statusFilter === "all" || quote.status === statusFilter) && (serviceFilter === null || quote.serviceCatalogId === serviceFilter),
      ),
    [items, statusFilter, serviceFilter],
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
      width: 100,
      sortValue: (quote) => workOrderCode(quote) ?? "",
      render: (quote) =>
        quote.workOrderId ? (
          workOrderCode(quote) ?? <span className="ondas-orcamentos-1" >{codeOf(quote.workOrderId) === null ? "Indisponível" : "…"}</span>
        ) : (
          <span className="ondas-orcamentos-1" >Avulso</span>
        ),
    },
    {
      key: "serviceCatalogId",
      header: "Serviço",
      sortable: true,
      sortValue: (quote) => serviceName(quote) ?? quote.serviceCatalogId,
      render: (quote) => (
        <span>
          {serviceName(quote) ?? <span className="ondas-orcamentos-2" >{shortRef(quote.serviceCatalogId)}</span>}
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
          (quote.ownerName ?? <span className="ondas-orcamentos-1" >Sem cliente</span>)
        ),
    },
    {
      key: "vehiclePlate",
      header: "Placa",
      sortable: true,
      width: 90,
      sortValue: (quote) => quote.vehiclePlate ?? "",
      render: (quote) => quote.vehiclePlate ?? <span className="ondas-orcamentos-1" >Sem placa</span>,
    },
    {
      key: "frozenTotal",
      header: "Total",
      sortable: true,
      width: narrow ? 110 : 140,
      align: "right",
      tabular: true,
      sortValue: (quote) => quote.frozenTotal,
      render: (quote) => <span className="ondas-orcamentos-3" >{formatMoney(quote.frozenTotal, quote.frozenCurrency)}</span>,
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: narrow ? 150 : 220,
      sortValue: (quote) => getServiceQuoteStatusLabel(quote.status),
      render: (quote) => (
        <span className="ondas-orcamentos-4" >
          {!narrow && isIncomplete(quote) ? <><Chip tone="warning">Faltam dados</Chip> </> : null}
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

  // A busca da sidebar usa a mesma janela, ordenação e filtros da lista; a escolha abre o detalhe.
  const { firstSearchPage, setSearch } = dense;
  const findInSidebar = useCallback((search: string) => firstSearchPage(search).map((item) => ({
    id: item.id,
    label: [item.number ? `Orçamento ${item.number}` : "Orçamento", references.serviceLabelById.get(item.serviceCatalogId), item.vehiclePlate, formatMoney(item.frozenTotal, item.frozenCurrency)].filter(Boolean).join(" · "),
    open: () => {
      setSearch(search);
      setExpandedId(item.id);
    },
  })), [firstSearchPage, setSearch, references.serviceLabelById]);
  usePaletteSource(permissions.includes("service_quotes:read") && !refused && source === "api" && !loading ? findInSidebar : null);

  // Na janela estreita, larguras proporcionais reservam espaço para nome, valor e situação.
  const narrowWidths: Readonly<Record<string, string>> = {serviceCatalogId: "28%",customerId: "26%",frozenTotal: "25%",status: "21%"};
  const visibleColumns = narrow ? columns.filter((column) => !SECONDARY_COLUMNS.has(column.key)).map((column) => ({ ...column, width: narrowWidths[column.key] ?? column.width })) : columns;

  // Cartões e barras contam o mesmo recorte da busca: o número é o de linhas que aparecem ao clicar.
  const counted = useMemo(() => filterWithLabels(items, { search: dense.search, isActive: "all" }), [filterWithLabels, items, dense.search]);
  const countBy = (status: ServiceQuoteStatus) => counted.filter((quote) => quote.status === status).length;
  const serviceLabel = (id: string) => references.serviceLabelById.get(id) ?? shortRef(id);
  const byService = useMemo(() => {
    const groups = new Map<string, number>();
    for (const quote of counted) groups.set(quote.serviceCatalogId, (groups.get(quote.serviceCatalogId) ?? 0) + 1);
    return [...groups.entries()].sort((a, b) => b[1] - a[1]);
  }, [counted]);

  // Um filtro por vez (cartão ou barra); a busca continua valendo.
  function applyFilter(next: { readonly status?: ServiceQuoteStatus; readonly service?: string }) {
    setStatusFilter(next.status ?? "all");
    setServiceFilter(next.service ?? null);
    setExpandedId(null);
    dense.setPage(1);
  }

  const filterLabel = serviceFilter !== null ? `Serviço ${serviceLabel(serviceFilter)}` : statusFilter !== "all" ? STATUS_FILTER_LABEL[statusFilter] : null;
  const noFilter = statusFilter === "all" && serviceFilter === null;

  const kpiCards = [
    { key: "all" as const, label: "Total de orçamentos", hint: "todas as situações", value: counted.length, icon: FileText },
    { key: "draft" as const, label: STATUS_FILTER_LABEL.draft, hint: "aguardando decisão", value: countBy("draft"), icon: FilePen },
    { key: "approved" as const, label: STATUS_FILTER_LABEL.approved, hint: "viraram ordem de serviço", value: countBy("approved"), icon: CheckCircle2 },
    { key: "rejected" as const, label: STATUS_FILTER_LABEL.rejected, hint: "não aceitos", value: countBy("rejected"), icon: XCircle },
    { key: "void" as const, label: STATUS_FILTER_LABEL.void, hint: "sem efeito", value: countBy("void"), icon: Ban },
  ];

  // Só as linhas à vista, e só o que a lista de OS não trouxe.
  const { workOrderLabelById, loading: referencesLoading } = references;
  useEffect(() => {
    if (referencesLoading) return;
    askWorkOrderCodes(dense.visibleItems.flatMap((quote) => (quote.workOrderId && !workOrderLabelById.has(quote.workOrderId) ? [quote.workOrderId] : [])));
  }, [askWorkOrderCodes, dense.visibleItems, referencesLoading, workOrderLabelById]);

  const header = (
    <PageHeader
      kicker="Operação"
      title="Orçamentos"
      subtitle="Preço congelado a partir da Tarifa vigente — OS, serviço, valor, quantidade, total e situação."
      actions={
        refused ? undefined : (
          <>
            {canCreate ? (
              <Button type="button" onClick={() => setModalOpen(true)}>
                <Plus size={16} aria-hidden /> Novo orçamento
              </Button>
            ) : null}
          </>
        )
      }
    />
  );

  if (refused) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos orçamentos. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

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

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.slice(0, 4).map((card) => {
          const pressed = card.key === "all" ? noFilter : statusFilter === card.key;
          const marked = pressed && card.key !== "all";
          return (
            <KpiStatCard
              key={card.key}
              icon={card.icon}
              iconBg="var(--surface-panel-muted)"
              iconColor="var(--color-status-info)"
              value={noData ? "—" : card.value.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(card.key === "all" || pressed ? {} : { status: card.key })}
            />
          );
        })}
      </div>

      <div className="pat-ab-detail-actions">
        {kpiCards.slice(4).map((card) => (
          <button key={card.key} type="button" className="pat-btn"
            aria-pressed={card.key === "all" ? noFilter : statusFilter === card.key}
            onClick={() => applyFilter(card.key === "all" || statusFilter === card.key ? {} : { status: card.key })}>
            {card.label}: {noData ? "—" : card.value.toLocaleString("pt-BR")}
          </button>
        ))}
      </div>

      {byService.length > 0 ? (
        <Card
          title="Orçamentos por serviço"
          action={
            <span className="ondas-orcamentos-5" >
              {byService.length > MAX_SERVICE_BARS ? `os ${MAX_SERVICE_BARS} com mais orçamentos` : null}
              {truncated ? ` nos primeiros ${items.length} de ${total}` : null}
            </span>
          }
        >
          <ProportionBars
            ariaLabel="Orçamentos por serviço"
            pressedKey={serviceFilter}
            onSelect={(key) => applyFilter(serviceFilter === key ? {} : { service: key })}
            items={byService.slice(0, MAX_SERVICE_BARS).map(([id, count]) => ({
              key: id,
              label: serviceLabel(id),
              value: count,
              displayValue: count.toLocaleString("pt-BR"),
              color: "var(--color-status-info)",
            }))}
          />
        </Card>
      ) : null}

      <Card
        title="Orçamentos"
        action={
          <span className="ondas-orcamentos-5" >
            {dense.total} registro(s)
            {truncated ? ` · janela: primeiros ${items.length} de ${total}` : ""}
          </span>
        }
      >
        <FilterChip label={filterLabel} onClear={() => applyFilter({})} />
        <FilterChip label={dense.search.trim() ? `Busca: ${dense.search.trim()}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os orçamentos"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhum orçamento encontrado"
            detail={
              dense.hasActiveFilters || !noFilter
                ? "Ajuste a busca ou a situação para encontrar orçamentos."
                : "Crie o primeiro orçamento para congelar o preço de um serviço."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(quote) => quote.id}
              columns={visibleColumns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(quote) => setExpandedId((current) => (current === quote.id ? null : quote.id))}
              expandedKey={expandedId}
              cellTitle={cellTitle}
              renderDetail={(quote) => (
                <QuoteDetail
                  quote={quote}
                  workOrder={quote.workOrderId ? workOrderCode(quote) ?? (codeOf(quote.workOrderId) === null ? "Indisponível" : "…") : "Avulso"}
                  service={serviceName(quote) ?? shortRef(quote.serviceCatalogId)}
                  customer={quote.customerId ? customerName(quote) ?? shortRef(quote.customerId) : "Sem cliente"}
                  canApprove={canApprove}
                  canUpdate={canUpdate}
                  onOpen={(gesture) => openQuote(quote, gesture)}
                  onShare={() => void shareQuote(quote)}
                  onVoid={() => void voidQuote(quote)}
                />
              )}
            />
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
  workOrder,
  service,
  customer,
  canApprove,
  canUpdate,
  onOpen,
  onShare,
  onVoid,
}: {
  readonly quote: ServiceQuoteRow;
  readonly workOrder: string;
  readonly service: string;
  readonly customer: string;
  readonly canApprove: boolean;
  readonly canUpdate: boolean;
  readonly onOpen: (gesture: "decide" | "complete") => void;
  readonly onShare: () => void;
  readonly onVoid: () => void;
}) {
  const draft = quote.status === "draft";
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid ondas-orcamentos-6" >
        <div className="pat-ab-detail-col">
          <DetailProp label="Número">{quote.number ?? "Orçamento sem número"}</DetailProp>
          <DetailProp label="Ordem de serviço">{workOrder}</DetailProp>
          <DetailProp label="Serviço">{service}</DetailProp>
          <DetailProp label="Cliente">{customer}</DetailProp>
          <DetailProp label="Placa">{quote.vehiclePlate ?? "Sem placa"}</DetailProp>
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
          <DetailProp label="Total">{formatMoney(quote.frozenTotal, quote.frozenCurrency)}</DetailProp>
          <DetailProp label="Situação">{getServiceQuoteStatusLabel(quote.status)}</DetailProp>
          <DetailProp label="Origem do preço">{getServiceQuotePriceSourceLabel(quote.priceSource)}</DetailProp>
        </div>
      </div>
      {isIncomplete(quote) ? <p role="note" className="ondas-orcamentos-7" >{missingFieldsMessage(quote.missingFields)}</p> : null}
      <div className="pat-ab-detail-actions">
        {draft && canApprove ? (
          <Button type="button" size="sm" className="ui-button ui-button--primary ui-button--sm ondas-orcamentos-8"  onClick={() => onOpen("decide")}>
            <ClipboardCheck size={14} aria-hidden /> Analisar
          </Button>
        ) : null}
        {isIncomplete(quote) && canUpdate ? (
          <Button type="button" size="sm" variant="secondary" className="ui-button ui-button--secondary ui-button--sm ondas-orcamentos-8"  onClick={() => onOpen("complete")}>
            <Pencil size={14} aria-hidden /> Completar dados
          </Button>
        ) : null}
        {!draft ? (
          <Button type="button" size="sm" variant="secondary" className="ui-button ui-button--secondary ui-button--sm ondas-orcamentos-8"  onClick={() => onOpen("decide")}>
            <Eye size={14} aria-hidden /> Ver
          </Button>
        ) : null}
        {canUpdate && quote.status !== "void" ? (
          <>
            <Button type="button" size="sm" variant="ghost" className="ui-button ui-button--ghost ui-button--sm ondas-orcamentos-8"  onClick={onShare}>
              <Share2 size={14} aria-hidden /> Compartilhar
            </Button>
            <Button type="button" size="sm" variant="ghost" className="ui-button ui-button--ghost ui-button--sm ondas-orcamentos-8"  onClick={onVoid}>
              <Ban size={14} aria-hidden /> Anular
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

export default OrcamentosPage;
