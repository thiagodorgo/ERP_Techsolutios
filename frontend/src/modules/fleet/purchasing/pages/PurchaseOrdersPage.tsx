import { Check, CheckCircle2, FilePlus2, Pencil, PencilLine, Send, X, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import { DenseListPagination, DenseTable, useDenseList, type DenseColumn, type DenseListSort } from "../../../../components/dense-list";

import { Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { canPurchaseOrderAction, PURCHASE_ORDER_PERMISSIONS } from "../permissions";
import { changePurchaseOrder, decidePurchaseOrder, listPurchaseOrders, type PurchaseOrderContext, type PurchaseOrderRow } from "../purchase-orders.service";
import { moneyLabel, orderTotalLabel } from "../total";
import { PurchaseQuotesPanel } from "./PurchaseQuotesPanel";

const STATUS_LABEL: Readonly<Record<string, string>> = { draft: "Rascunho", submitted: "Aguardando aprovação", approved: "Aprovado", rejected: "Rejeitado", ordered: "Pedido feito", received: "Recebido", canceled: "Cancelado", cancelled: "Cancelado" };

type OrderAction = "edit" | "submit" | "approve" | "reject" | "order";

const columns: DenseColumn<PurchaseOrderRow>[] = [
  { key: "title", header: "Pedido", width: "28%", sortable: true, sortValue: (order) => order.title, render: (order) => <strong title={order.title}>{order.title}</strong> },
  { key: "supplier", header: "Fornecedor", width: "28%", sortable: true, sortValue: (order) => order.supplierName ?? "", render: (order) => <span title={order.supplierName ?? undefined}>{order.supplierName ?? "Fornecedor não informado"}</span> },
  { key: "count", header: "Itens", width: "12%", align: "right", render: (order) => order.items.length },
  { key: "total", header: "Total", width: "14%", align: "right", render: (order) => orderTotalLabel(order.items) },
  { key: "status", header: "Situação", width: "18%", sortable: true, sortValue: (order) => STATUS_LABEL[order.status] ?? "", render: (order) => <Chip>{STATUS_LABEL[order.status] ?? "Em andamento"}</Chip> },
];

export function PurchaseOrdersContent({ items, permissions, busyId, onAction, expandedId = null, onToggle, sort = null, onSort }: { items: readonly PurchaseOrderRow[]; permissions: readonly string[]; busyId?: string | null; onAction?: (id: string, action: OrderAction) => void; expandedId?: string | null; onToggle?: (id: string) => void; sort?: DenseListSort | null; onSort?: (key: string) => void }) {
  if (!items.length) return <StatePanel embedded tone="empty" title="Nenhum pedido de compra" detail="Crie um pedido para iniciar o fluxo de aprovação." />;
  const canUpdate = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.update);
  const canApprove = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.approve);
  return <DenseTable rows={items} keyForRow={(order) => order.id} columns={columns} sort={sort} onSort={onSort ?? (() => undefined)} onRowClick={(order) => onToggle?.(order.id)} expandedKey={expandedId} renderDetail={(order) => <div className="pat-ab-detail-content">
    {order.items.map((item) => <DetailProp key={item.id} label={item.description}>{item.quantity} × {moneyLabel(item.unitValue)}</DetailProp>)}
    <DetailProp label="Total">{orderTotalLabel(order.items)}</DetailProp>
    <div className="pat-ab-detail-actions">
      {canUpdate && order.status === "draft" ? <><Button size="sm" variant="secondary" onClick={() => onAction?.(order.id, "edit")} disabled={busyId === order.id}><Pencil size={14} aria-hidden /> Editar</Button><Button size="sm" onClick={() => onAction?.(order.id, "submit")} disabled={busyId === order.id}><FilePlus2 size={14} aria-hidden /> Enviar</Button></> : null}
      {canApprove && order.status === "submitted" ? <><Button size="sm" onClick={() => onAction?.(order.id, "approve")} disabled={busyId === order.id}><Check size={14} aria-hidden /> Aprovar</Button><Button size="sm" variant="danger" onClick={() => onAction?.(order.id, "reject")} disabled={busyId === order.id}><X size={14} aria-hidden /> Rejeitar</Button></> : null}
      {canUpdate && order.status === "approved" ? <Button size="sm" onClick={() => onAction?.(order.id, "order")} disabled={busyId === order.id}>Marcar como pedido</Button> : null}
    </div>
  </div>} />;
}

const INDICATORS = [
  { id: "draft", statuses: ["draft"], label: "Rascunhos", icon: PencilLine, color: "var(--color-status-info)", bg: "var(--surface-panel-muted)" },
  { id: "submitted", statuses: ["submitted"], label: "Em aprovação", icon: Send, color: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
  { id: "approved", statuses: ["approved", "ordered", "received"], label: "Aprovados", icon: CheckCircle2, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
  { id: "closed", statuses: ["rejected", "canceled", "cancelled"], label: "Recusados ou cancelados", icon: XCircle, color: "var(--ps-perigo)", bg: "var(--ps-perigo-fundo)" },
] as const;

const matchesStatus = (statuses: readonly string[], order: PurchaseOrderRow) => statuses.includes(order.status);

function searchOrders(orders: readonly PurchaseOrderRow[], { search }: { search: string }) {
  const query = search.trim().toLocaleLowerCase("pt-BR");
  return orders.filter((order) => `${order.title} ${order.supplierName ?? ""}`.toLocaleLowerCase("pt-BR").includes(query));
}

export function PurchaseOrdersPage() {
  const { session } = useAuth(); const { activeContext } = useTenantContext(); const { permissions } = usePermissions();
  const [items, setItems] = useState<PurchaseOrderRow[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null); const [busyId, setBusyId] = useState<string | null>(null); const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const context = useMemo<PurchaseOrderContext>(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions ? [...activeContext.permissions] : undefined }), [activeContext, session?.accessToken]);
  const canRead = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.read);
  const refresh = useCallback(async () => { if (!canRead) { setLoading(false); return; } setLoading(true); setError(null); try { setItems(await listPurchaseOrders(context)); setLastUpdatedAt(new Date().toISOString()); } catch { setError("Não foi possível consultar os pedidos de compra."); } finally { setLoading(false); } }, [canRead, context]);
  useEffect(() => { void refresh(); }, [refresh]);
  const onAction = useCallback(async (id: string, action: OrderAction) => { if (action === "edit") return; setBusyId(id); setError(null); try { if (action === "approve" || action === "reject") await decidePurchaseOrder(context, id, action, action === "reject" ? "Recusado pela análise" : undefined); else await changePurchaseOrder(context, id, action === "submit" ? "submitted" : "ordered"); await refresh(); } catch { setError("Não foi possível concluir a ação no pedido."); } finally { setBusyId(null); } }, [context, refresh]);
  const createAction = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.create) ? <Button><FilePlus2 size={18} /> Novo pedido</Button> : undefined;
  const [filter, setFilter] = useState<(typeof INDICATORS)[number]["id"] | null>(null);
  const [foundId, setFoundId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [tab, setTab] = useState<"orders" | "quotes">("orders");
  const canReadQuotes = permissions.includes("purchase_quotes:read");
  const indicator = INDICATORS.find((card) => card.id === filter);
  const foundOrder = items.find((order) => order.id === foundId);
  const filtered = useMemo(() => items.filter((order) => (!indicator || matchesStatus(indicator.statuses, order)) && (!foundOrder || order.id === foundOrder.id)), [indicator, foundOrder, items]);
  const dense = useDenseList({ items: filtered, columns, defaultSort: { key: "title", dir: "asc" }, filter: searchOrders });
  const paletteSource = useCallback((search: string) => searchOrders(items, { search }).map((order) => ({
      id: order.id,
      label: [order.title, order.supplierName].filter(Boolean).join(" · "),
      open: () => { setFilter(null); setFoundId(order.id); setExpandedId(order.id); },
    })), [items]);
  usePaletteSource(canRead && tab === "orders" && items.length > 0 ? paletteSource : null);
  // Trocar de organização fecha o detalhe e tira o filtro.
  useEffect(() => { setFilter(null); setFoundId(null); setExpandedId(null); setItems([]); }, [activeContext?.tenantId]);
  let body;
  if (!canRead) body = <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os pedidos de compra desta organização." />;
  else if (loading && items.length === 0) body = <Skeleton lines={5} />;
  else if (error && items.length === 0) body = <StatePanel tone="error" title="Não foi possível carregar os pedidos" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} />;
  else body = <>
    <div className="pat-kpi-row pat-kpi-row--4">{INDICATORS.map((card) => <KpiStatCard key={card.id} icon={card.icon} iconBg={card.bg} iconColor={card.color} value={items.filter((order) => matchesStatus(card.statuses, order)).length} label={card.label} pressed={filter === card.id} onClick={() => { setFoundId(null); setFilter(filter === card.id ? null : card.id); }} />)}</div>
    <FilterChip label={indicator?.label ?? null} onClear={() => setFilter(null)} />
    <FilterChip label={foundOrder?.title ?? null} onClear={() => { setFoundId(null); setExpandedId(null); }} />
    <Card title="Pedidos">
      {dense.total === 0 ? <StatePanel embedded tone="empty" title="Nenhum pedido neste filtro" detail="Tire o filtro para ver todos." /> : <><PurchaseOrdersContent items={dense.visibleItems} permissions={permissions} busyId={busyId} onAction={onAction} expandedId={expandedId} onToggle={(id) => setExpandedId((current) => (current === id ? null : id))} sort={dense.sort} onSort={dense.toggleSort} /><DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} /></>}
    </Card>
  </>;
  const tabs = canReadQuotes ? <div className="pat-os-tabs" role="tablist" aria-label="Compras" style={{ alignSelf: "flex-start" }}>{([["orders", "Pedidos"], ["quotes", "Cotações"]] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => setTab(key)}>{label}</button>)}</div> : null;
  if (tab === "quotes" && canReadQuotes) return <section className="page-stack" aria-label="Pedidos de compra"><PageHeader kicker="FROTA" title="Cotações de compra" subtitle="Cotações e envio do link ao fornecedor." />{tabs}<PurchaseQuotesPanel key={activeContext?.tenantId} context={context} canShare={permissions.includes("purchase_quotes:share")} /></section>;
  return <section className="page-stack" aria-label="Pedidos de compra"><PageHeader kicker="FROTA" title="Pedidos de compra" subtitle="Criação, aprovação e acompanhamento dos pedidos da frota." actions={createAction} />{tabs}{error && items.length > 0 ? <><StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /><StatePanel embedded tone="error" title="Ação não concluída" detail={error} /></> : null}{items.length === 0 && !loading && !error && canRead ? <StatePanel tone="empty" title="Nenhum pedido de compra" detail="Crie um pedido para iniciar o fluxo de aprovação." actions={createAction ? <StatePanelAction label="Novo pedido" onClick={() => undefined} /> : undefined} /> : body}</section>;
}
