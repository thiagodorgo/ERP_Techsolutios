import { Check, FilePlus2, Pencil, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Alert, Button, Card, Chip, EmptyState, Skeleton } from "../../../../components/ui";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { canPurchaseOrderAction, PURCHASE_ORDER_PERMISSIONS } from "../permissions";
import { changePurchaseOrder, decidePurchaseOrder, listPurchaseOrders, type PurchaseOrderContext, type PurchaseOrderRow } from "../purchase-orders.service";

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: "var(--space-12)" };
const actionsStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-8)", marginTop: "var(--space-12)" };
const itemStyle: CSSProperties = { display: "flex", justifyContent: "space-between", gap: "var(--space-8)", padding: "var(--space-6) 0", borderBottom: "1px solid var(--border-subtle)" };

const STATUS_LABEL: Readonly<Record<string, string>> = { draft: "Rascunho", submitted: "Aguardando aprovação", approved: "Aprovado", rejected: "Recusado", ordered: "Pedido feito", received: "Recebido", canceled: "Cancelado", cancelled: "Cancelado" };

export function PurchaseOrdersContent({ items, permissions, busyId, onAction }: { items: readonly PurchaseOrderRow[]; permissions: readonly string[]; busyId?: string | null; onAction?: (id: string, action: "edit" | "submit" | "approve" | "reject" | "order") => void }) {
  if (!items.length) return <EmptyState title="Nenhum pedido de compra" detail="Crie um pedido para iniciar o fluxo de aprovação." />;
  const canUpdate = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.update);
  const canApprove = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.approve);
  return <div style={gridStyle}>{items.map((order) => <Card key={order.id}>
    <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-8)" }}><strong>{order.title}</strong><Chip>{STATUS_LABEL[order.status] ?? "Em andamento"}</Chip></div>
    <p style={{ color: "var(--text-secondary)" }}>{order.supplierName ?? "Fornecedor não informado"}</p>
    <div>{order.items.map((item) => <div key={item.id} style={itemStyle}><span>{item.description}</span><span>{item.quantity} × {item.unitValue === null ? "—" : `R$ ${item.unitValue}`}</span></div>)}</div>
    <div style={actionsStyle}>
      {canUpdate && order.status === "draft" ? <><Button variant="secondary" onClick={() => onAction?.(order.id, "edit")} disabled={busyId === order.id}><Pencil size={16} /> Editar</Button><Button onClick={() => onAction?.(order.id, "submit")} disabled={busyId === order.id}><FilePlus2 size={16} /> Enviar</Button></> : null}
      {canApprove && order.status === "submitted" ? <><Button onClick={() => onAction?.(order.id, "approve")} disabled={busyId === order.id}><Check size={16} /> Aprovar</Button><Button variant="secondary" onClick={() => onAction?.(order.id, "reject")} disabled={busyId === order.id}><X size={16} /> Rejeitar</Button></> : null}
      {canUpdate && order.status === "approved" ? <Button onClick={() => onAction?.(order.id, "order")} disabled={busyId === order.id}>Marcar como pedido</Button> : null}
    </div>
  </Card>)}</div>;
}

export function PurchaseOrdersPage() {
  const { session } = useAuth(); const { activeContext } = useTenantContext(); const { permissions } = usePermissions();
  const [items, setItems] = useState<PurchaseOrderRow[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null); const [busyId, setBusyId] = useState<string | null>(null); const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const context = useMemo<PurchaseOrderContext>(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions ? [...activeContext.permissions] : undefined }), [activeContext, session?.accessToken]);
  const canRead = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.read);
  const refresh = useCallback(async () => { if (!canRead) { setLoading(false); return; } setLoading(true); setError(null); try { setItems(await listPurchaseOrders(context)); setLastUpdatedAt(new Date().toISOString()); } catch { setError("Não foi possível consultar os pedidos de compra."); } finally { setLoading(false); } }, [canRead, context]);
  useEffect(() => { void refresh(); }, [refresh]);
  const onAction = useCallback(async (id: string, action: "edit" | "submit" | "approve" | "reject" | "order") => { if (action === "edit") return; setBusyId(id); setError(null); try { if (action === "approve" || action === "reject") await decidePurchaseOrder(context, id, action, action === "reject" ? "Recusado pela análise" : undefined); else await changePurchaseOrder(context, id, action === "submit" ? "submitted" : "ordered"); await refresh(); } catch { setError("Não foi possível concluir a ação no pedido."); } finally { setBusyId(null); } }, [context, refresh]);
  const createAction = canPurchaseOrderAction(permissions, PURCHASE_ORDER_PERMISSIONS.create) ? <Button><FilePlus2 size={18} /> Novo pedido</Button> : undefined;
  let body;
  if (!canRead) body = <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os pedidos de compra desta organização." />;
  else if (loading && items.length === 0) body = <Skeleton lines={5} />;
  else if (error && items.length === 0) body = <StatePanel tone="error" title="Não foi possível carregar os pedidos" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} />;
  else body = <PurchaseOrdersContent items={items} permissions={permissions} busyId={busyId} onAction={onAction} />;
  return <section aria-label="Pedidos de compra"><PageHeader kicker="FROTA" title="Pedidos de compra" subtitle="Criação, aprovação e acompanhamento dos pedidos da frota." actions={createAction} />{error && items.length > 0 ? <><StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /><Alert title="Ação não concluída" tone="danger">{error}</Alert></> : null}{items.length === 0 && !loading && !error && canRead ? <StatePanel tone="empty" title="Nenhum pedido de compra" detail="Crie um pedido para iniciar o fluxo de aprovação." actions={createAction ? <StatePanelAction label="Novo pedido" onClick={() => undefined} /> : undefined} /> : body}</section>;
}
