import { useMemo } from "react";
import { StatePanel } from "../../../../components/patterns";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import type { PurchaseOrderContext } from "../purchase-orders.service";
import { PurchaseQuotesPanel } from "./PurchaseQuotesPanel";

/** A mesma tela de Cotações da aba de Compras, com acesso independente de Pedidos. */
export function PurchaseQuotesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const context = useMemo<PurchaseOrderContext>(() => ({
    token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId,
    role: activeContext?.role, permissions: activeContext?.permissions ? [...activeContext.permissions] : undefined,
  }), [activeContext, session?.accessToken]);
  if (!permissions.includes("purchase_quotes:read") || !permissions.includes("screen:fleet.purchase-quotes")) {
    return <StatePanel tone="error" title="Sem acesso às cotações" detail="O seu perfil não permite consultar cotações de compra." />;
  }
  return <section className="page-stack" aria-label="Cotações de compra">
    <PurchaseQuotesPanel key={`${activeContext?.tenantId}|${activeContext?.branchId}|${session?.user.id}`} context={context}
      permissions={permissions} canShare={permissions.includes("purchase_quotes:share")} />
  </section>;
}
