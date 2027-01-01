import { Check, CheckCircle2, FilePlus2, PackageCheck, Pencil, PencilLine, Send, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { DenseListPagination, DenseTable, useDenseList, type DenseColumn, type DenseListSort } from "../../../../components/dense-list";

import { Alert, Button, Card, Chip, EmptyState, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { DetailProp, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { canPurchaseOrderAction, PURCHASE_ORDER_PERMISSIONS } from "../permissions";
import { canReceiveOrder, changePurchaseOrder, decidePurchaseOrder, getPurchaseOrder, listPurchaseOrders, savePurchaseOrder, type PurchaseOrderContext, type PurchaseOrderRow } from "../purchase-orders.service";
import { moneyLabel, orderTotalLabel } from "../total";
import { PurchaseQuotesPanel } from "./PurchaseQuotesPanel";
import { PurchaseDraftModal } from "./PurchaseDraftModal";
import { PurchaseReceiptModal } from "./PurchaseReceiptModal";

const STATUS_LABEL: Readonly<Record<string, string>> = { draft: "Rascunho", submitted: "Em aprovação", approved: "Aprovado", rejected: "Rejeitado", ordered: "Pedido feito", received: "Recebido", partial: "Recebido em parte", canceled: "Cancelado", cancelled: "Cancelado" };

function displayStatus(order: PurchaseOrderRow): string {
  if (order.status === "received" && order.items.some((item) => Number(item.remainingQuantity) > 0)) return "partial";
  return order.status === "cancelled" ? "canceled" : order.status;
}

const formatQuantity = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 });
function quantityLabel(value: number, unit = "un"): string {
  return Number.isFinite(value) ? `${formatQuantity.format(value)} ${unit}` : "—";
}

const orderDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" });
const dateLabel = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : orderDate.format(date);
};

const dueDateLabel = (day: string | null) => day ? day.split("-").reverse().join("/") : "—";

type OrderAction = "edit" | "submit" | "approve" | "reject" | "order" | "receive" | "cancel";

const CANCELABLE_ORDER = ["draft", "approved", "ordered", "rejected"];

const columns: DenseColumn<PurchaseOrderRow>[] = [
  { key: "title", header: "Pedido", width: "26%", sortable: true, sortValue: (order) => order.title, render: (order) => <span title={order.title}>{order.title}</span> },
  { key: "supplier", header: "Fornecedor", width: "22%", sortable: true, sortValue: (order) => order.supplierName ?? "", render: (order) => <span title={order.supplierName ?? undefined}>{order.supplierName ?? "Fornecedor não informado"}</span> },
  { key: "count", header: "Itens", width: "8%", align: "right", render: (order) => order.items.length },
  { key: "total", header: "Total", width: "18%", align: "right", tabular: true, render: (order) => orderTotalLabel(order.items) },
  { key: "status", header: "Situação", width: "26%", sortable: true, sortValue: (order) => STATUS_LABEL[displayStatus(order)] ?? "", render: (order) => <Chip>{STATUS_LABEL[displayStatus(order)] ?? "Em andamento"}</Chip> },
];

export function PurchaseOrdersContent({ items, permissions, busyId, onAction, expandedId = null, detail, onToggle, sort = null, onSort }: {
  items: readonly PurchaseOrderRow[];
  permissions: readonly string[];
  busyId?: string | null;
  onAction?: (id: string, action: OrderAction) => void;
  expandedId?: string | null;
  detail?: PurchaseOrderRow | null;
  onToggle?: (id: string) => void;
  sort?: DenseListSort | null;
  onSort?: (key: string) => void;
}) {
  if (!items.length) return <EmptyState title="Nenhum pedido de compra" detail="Crie um pedido para iniciar o fluxo de aprovação." />;
  const canUpdate = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.update);
  const canApprove = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.approve);
  const canReceive = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.receive);
  return <DenseTable rows={items} keyForRow={(order) => order.id} columns={columns} sort={sort} onSort={onSort ?? (() => undefined)} onRowClick={(order) => onToggle?.(order.id)} expandedKey={expandedId} renderDetail={(listed) => {
    const order = detail?.id === listed.id ? detail : listed;
    return <div className="pat-ab-detail-content">
    <div className="fleet-purchase-order-properties">
      <DetailProp label="Fornecedor">{order.supplierName ?? "—"}</DetailProp>
      <DetailProp label="Pátio">{order.yardName ?? "—"}</DetailProp>
      <DetailProp label="Quem pediu">{order.requesterName ?? "—"}</DetailProp>
      <DetailProp label="Data do pedido">{dateLabel(order.createdAt)}</DetailProp>
      <DetailProp label="Quem aprovou">{order.approverName ?? "—"}</DetailProp>
      <DetailProp label="Nota fiscal">{order.receipts?.map((receipt) =>
        [receipt.number, receipt.series].filter(Boolean).join(" / ") || "—").join("; ") || "—"}</DetailProp>
      <DetailProp label="Vencimento">{order.receipts?.map((receipt) => dueDateLabel(receipt.dueDate)).join("; ") || "—"}</DetailProp>
      <DetailProp label="Total do pedido">{orderTotalLabel(order.items)}</DetailProp>
    </div>
    <table className="fleet-purchase-items" aria-label="Itens do pedido">
      <thead><tr><th scope="col">Item</th><th scope="col">Pedido</th><th scope="col">Recebido</th><th scope="col">Em aberto</th><th scope="col">Valor unitário</th><th scope="col">Total</th></tr></thead>
      <tbody>{order.items.map((item) => {
        const quantity = Number(item.quantity);
        const remaining = Number(item.remainingQuantity ?? (order.status === "received" ? undefined : item.quantity));
        return <tr key={item.id}>
          <th scope="row">{item.description}</th>
          <td>{quantityLabel(quantity, item.unit)}</td>
          <td>{quantityLabel(quantity - remaining, item.unit)}</td>
          <td>{quantityLabel(remaining, item.unit)}</td>
          <td>{item.unitValue === null ? "sem preço" : moneyLabel(item.unitValue)}</td>
          <td>{item.unitValue === null ? "sem preço" : orderTotalLabel([item])}</td>
        </tr>;
      })}</tbody>
    </table>
    <div className="pat-ab-detail-actions" style={{ marginTop: "var(--space-12)" }}>
      {canUpdate && order.status === "draft" ? <><Button size="sm" variant="secondary" onClick={() => onAction?.(order.id, "edit")} disabled={busyId === order.id}><Pencil size={14} aria-hidden /> Editar</Button><Button size="sm" onClick={() => onAction?.(order.id, "submit")} disabled={busyId === order.id}><FilePlus2 size={14} aria-hidden /> Enviar</Button></> : null}
      {canApprove && order.status === "submitted" && order.canDecide === true ? (
        <>
          <Button size="sm" onClick={() => onAction?.(order.id, "approve")} disabled={busyId === order.id}><Check size={14} aria-hidden /> Aprovar</Button>
          <Button size="sm" variant="danger" onClick={() => onAction?.(order.id, "reject")} disabled={busyId === order.id}><X size={14} aria-hidden /> Rejeitar</Button>
        </>
      ) : null}
      {canUpdate && order.status === "approved" ? <Button size="sm" onClick={() => onAction?.(order.id, "order")} disabled={busyId === order.id}>Marcar como pedido</Button> : null}
      {canUpdate && CANCELABLE_ORDER.includes(order.status) ? (
        <Button size="sm" variant="secondary" disabled={busyId === order.id} onClick={() => onAction?.(order.id, "cancel")}>Cancelar pedido</Button>
      ) : null}
      {canReceive && canReceiveOrder(order) ? <Button size="sm" onClick={() => onAction?.(order.id, "receive")} disabled={busyId === order.id}><PackageCheck size={14} aria-hidden /> Receber</Button> : null}
    </div>
    </div>;
  }} />;
}

const INDICATORS = [
  { status: "draft", label: "Rascunho", icon: PencilLine, color: "var(--color-status-info)", bg: "var(--surface-panel-muted)" },
  { status: "submitted", label: "Em aprovação", icon: Send, color: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
  { status: "approved", label: "Aprovados", icon: CheckCircle2, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
  { status: "ordered", label: "Pedidos feitos", icon: FilePlus2, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
] as const;

export function PurchaseOrdersPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return <PurchaseOrdersScreen key={`${activeContext?.tenantId}|${activeContext?.branchId}|${session?.user.id}`} />;
}

function PurchaseOrdersScreen() {
  const { session } = useAuth(); const { activeContext } = useTenantContext(); const { permissions } = usePermissions();
  const [items, setItems] = useState<PurchaseOrderRow[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null); const [busyId, setBusyId] = useState<string | null>(null); const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const context = useMemo<PurchaseOrderContext>(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions ? [...activeContext.permissions] : undefined }), [activeContext, session?.accessToken]);
  const canRead = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.read);
  const refresh = useCallback(async () => { if (!canRead) { setLoading(false); return; } setLoading(true); setError(null); try { setItems(await listPurchaseOrders(context)); setLastUpdatedAt(new Date().toISOString()); } catch { setError("Não foi possível consultar os pedidos de compra."); } finally { setLoading(false); } }, [canRead, context]);
  useEffect(() => { void refresh(); }, [refresh]);
  const [filter, setFilter] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PurchaseOrderRow | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [detailError, setDetailError] = useState(false);
  const [receiving, setReceiving] = useState<PurchaseOrderRow | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ current: PurchaseOrderRow | null } | null>(null);
  const [receiptNotice, setReceiptNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<"orders" | "quotes">("orders");
  const canReadQuotes = permissions.includes("purchase_quotes:read") && permissions.includes("screen:fleet.purchase-quotes");
  const canReceive = permissions.includes(PURCHASE_ORDER_PERMISSIONS.receive);
  const canApprove = permissions.includes(PURCHASE_ORDER_PERMISSIONS.approve);
  const canUpdate = permissions.includes(PURCHASE_ORDER_PERMISSIONS.update);
  const canCreate = permissions.includes(PURCHASE_ORDER_PERMISSIONS.create) && permissions.includes("suppliers:read") && permissions.includes("yard:read");
  const createAction = canCreate ? <Button onClick={() => setDraft({ current: null })}><FilePlus2 size={18} aria-hidden /> Novo pedido</Button> : undefined;
  useEffect(() => {
    if (!expandedId || !canRead || tab !== "orders") return;
    let current = true;
    setDetail(null);
    setDetailError(false);
    void getPurchaseOrder(context, expandedId).then(
      (order) => { if (current) setDetail(order); },
      () => { if (current) setDetailError(true); },
    );
    return () => { current = false; };
  }, [canRead, context, detailAttempt, expandedId, tab]);

  async function onAction(id: string, action: OrderAction) {
    if (action === "edit") {
      if (detail?.id === id && detail.status === "draft") setDraft({ current: detail });
      return;
    }
    if (action === "receive") {
      if (canReceive && detail?.id === id && canReceiveOrder(detail)) setReceiving(detail);
      return;
    }
    if (action === "cancel") {
      if (canUpdate && detail?.id === id && CANCELABLE_ORDER.includes(detail.status)) {
        setCancelingId(id);
        setCancelError(null);
      }
      return;
    }
    if (action === "approve" || action === "reject") {
      if (!canApprove || detail?.id !== id || detail.canDecide !== true) return;
      if (action === "reject") {
        setRejectingId(id);
        setRejectReason("");
        setRejectError(null);
        return;
      }
    }
    await applyOrderAction(id, action);
  }

  async function applyOrderAction(id: string, action: "approve" | "reject" | "submit" | "order" | "cancel", reason?: string) {
    setBusyId(id);
    setError(null);
    try {
      if (action === "approve" || action === "reject") await decidePurchaseOrder(context, id, action, reason);
      else await changePurchaseOrder(context, id, { submit: "submitted", order: "ordered", cancel: "canceled" }[action]);
      if (action === "reject") setRejectingId(null);
      if (action === "cancel") setCancelingId(null);
      setDetail(null);
      setDetailAttempt((attempt) => attempt + 1);
      await refresh();
    } catch {
      if (action === "reject") setRejectError("Não foi possível rejeitar o pedido. Confira a situação e tente novamente.");
      else if (action === "cancel") setCancelError("Não foi possível cancelar o pedido. Consulte a situação novamente.");
      else setError("Não foi possível concluir a ação no pedido.");
    } finally {
      setBusyId(null);
    }
  }

  function confirmRejection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canApprove || !rejectingId || busyId || !rejectReason.trim() || detail?.id !== rejectingId || detail.canDecide !== true) return;
    setRejectError(null);
    void applyOrderAction(rejectingId, "reject", rejectReason.trim());
  }
  const filtered = useMemo(() => items.filter((order) => !filter || displayStatus(order) === filter), [filter, items]);
  const dense = useDenseList({ items: filtered, columns, defaultSort: { key: "title", dir: "asc" }, filter: (source, values) => { const query = values.search.toLocaleLowerCase("pt-BR").trim(); return source.filter((order) => `${order.title} ${order.supplierName ?? ""}`.toLocaleLowerCase("pt-BR").includes(query)); } });
  // Trocar de organização fecha o detalhe e tira o filtro.
  useEffect(() => { setFilter(null); setExpandedId(null); setItems([]); }, [activeContext?.tenantId]);
  let body;
  if (!canRead) body = <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os pedidos de compra desta organização." />;
  else if (loading && items.length === 0) body = <Skeleton lines={5} />;
  else if (error && items.length === 0) body = <StatePanel tone="error" title="Não foi possível carregar os pedidos" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} />;
  else body = <>
    <div className="pat-kpi-row pat-kpi-row--4">{INDICATORS.map((card) => <KpiStatCard key={card.status} icon={card.icon} iconBg={card.bg} iconColor={card.color} value={items.filter((order) => order.status === card.status).length} label={card.label} pressed={filter === card.status} onClick={() => setFilter(filter === card.status ? null : card.status)} />)}</div>
    {filter ? <div className="pat-filtro-chip-bar"><span className="pat-filtro-chip">{STATUS_LABEL[filter]}<button type="button" aria-label="Limpar o filtro" onClick={() => setFilter(null)}><X size={11} aria-hidden /></button></span></div> : null}
    <Card title="Pedidos">
      <div className="pat-os-toolbar">
        <Select aria-label="Filtrar pedidos por situação" value={filter ?? ""} onChange={(event) => setFilter(event.target.value || null)}>
          <option value="">Todas as situações</option>
          {Object.entries(STATUS_LABEL).filter(([status]) => status !== "cancelled").map(([status, label]) => (
            <option key={status} value={status}>{label}</option>
          ))}
        </Select>
      </div>
      {expandedId && detailError ? <StatePanel embedded tone="error" title="Não foi possível consultar o pedido" detail="Tente carregar os dados de novo para continuar." actions={<StatePanelAction label="Tentar novamente" onClick={() => setDetailAttempt((attempt) => attempt + 1)} />} /> : null}
      {expandedId && !detail && !detailError ? <p role="status">Consultando o pedido…</p> : null}
      {dense.total === 0 ? <StatePanel embedded tone="empty" title="Nenhum pedido neste filtro" detail="Tire o filtro para ver todos." /> : <><PurchaseOrdersContent items={dense.visibleItems} permissions={permissions} busyId={busyId} onAction={onAction} expandedId={expandedId} detail={detail} onToggle={(id) => { setDetail(null); setExpandedId((current) => current === id ? null : id); }} sort={dense.sort} onSort={dense.toggleSort} /><DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} /></>}
    </Card>
  </>;
  const tabs = canReadQuotes ? <div className="pat-os-tabs" role="tablist" aria-label="Compras" style={{ alignSelf: "flex-start" }}>{([["orders", "Pedidos"], ["quotes", "Cotações"]] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => setTab(key)}>{label}</button>)}</div> : null;
  if (tab === "quotes" && canReadQuotes) return <section className="page-stack" aria-label="Cotações de compra"><PurchaseQuotesPanel key={activeContext?.tenantId} context={context} navigation={tabs} permissions={permissions} canShare={permissions.includes("purchase_quotes:share")} /></section>;
  return <section className="page-stack" aria-label="Pedidos de compra"><PageHeader kicker="FROTA" title="Pedidos de compra" actions={createAction} />{tabs}{error && items.length > 0 ? <><StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /><Alert title="Ação não concluída" tone="danger">{error}</Alert></> : null}{items.length === 0 && !loading && !error && canRead ? <StatePanel tone="empty" title="Nenhum pedido de compra" detail="Crie um pedido para iniciar o fluxo de aprovação." /> : body}
    {draft ? <PurchaseDraftModal key={draft.current?.id ?? "novo"} current={draft.current} kind="order" context={context} permissions={permissions}
      onClose={() => setDraft(null)} onSave={async (payload) => {
        const saved = await savePurchaseOrder(context, payload, draft.current?.id);
        setDraft(null);
        setDetail(null);
        setExpandedId(saved.id);
        setDetailAttempt((attempt) => attempt + 1);
        void refresh();
      }} /> : null}
    {receiptNotice ? <div role="status"><Alert title="Recebimento registrado">{receiptNotice}</Alert></div> : null}
    {cancelingId && canUpdate && detail?.id === cancelingId && CANCELABLE_ORDER.includes(detail.status) ? (
      <Modal title="Cancelar pedido" open size="lg" onClose={() => { if (busyId !== cancelingId) setCancelingId(null); }}>
        <p>Cancelar o pedido «{detail.title}»?</p>
        {cancelError ? <div role="alert"><Alert title="Cancelamento não registrado" tone="danger">{cancelError}</Alert></div> : null}
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end", marginTop: "var(--space-12)" }}>
          <Button variant="secondary" disabled={busyId === cancelingId} onClick={() => setCancelingId(null)}>Voltar</Button>
          <Button variant="danger" disabled={busyId === cancelingId} onClick={() => { setCancelError(null); void applyOrderAction(cancelingId, "cancel"); }}>Confirmar cancelamento</Button>
        </div>
      </Modal>
    ) : null}
    {rejectingId && canApprove && detail?.id === rejectingId && detail.canDecide ? (
      <Modal title="Rejeitar pedido" open size="lg" onClose={() => { if (busyId !== rejectingId) setRejectingId(null); }}>
        <form onSubmit={confirmRejection}>
          {rejectError ? <div role="alert"><Alert title="Recusa não registrada" tone="danger">{rejectError}</Alert></div> : null}
          <Input id="purchase-order-rejection-reason" label="Motivo da recusa" value={rejectReason} required
            disabled={busyId === rejectingId} onChange={(event) => setRejectReason(event.target.value)} />
          <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end", marginTop: "var(--space-12)" }}>
            <Button type="button" variant="secondary" disabled={busyId === rejectingId} onClick={() => setRejectingId(null)}>Fechar</Button>
            <Button type="submit" variant="danger" disabled={busyId === rejectingId || !rejectReason.trim()}>Confirmar recusa</Button>
          </div>
        </form>
      </Modal>
    ) : null}
    {receiving && canReceive ? <PurchaseReceiptModal key={receiving.id} order={receiving} context={context} onClose={() => setReceiving(null)} onSaved={(receipt) => {
      const amountVisible = receipt.titleAmount !== null && permissions.includes("financial_titles:read");
      setReceiptNotice(receipt.titleId ? (amountVisible ? `Conta a pagar de ${moneyLabel(receipt.titleAmount)} gerada.` : "Conta a pagar gerada.") : "As quantidades recebidas foram registradas.");
      setReceiving(null);
      setDetail(null);
      setDetailAttempt((attempt) => attempt + 1);
      void refresh();
    }} /> : null}
  </section>;
}
