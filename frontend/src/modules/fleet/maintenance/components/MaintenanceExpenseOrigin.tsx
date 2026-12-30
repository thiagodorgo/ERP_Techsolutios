import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { DetailProp } from "../../../../components/patterns";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useFinanceApiContext } from "../../../finance/accounts/useFinancialAccounts";
import { listFieldExpenses } from "../../../finance/expenses/field-expenses.service";

const financePermissions = ["financial_entries:read", "financial_accounts:read", "finance:read",
  "financial_titles:read", "financial_receivables:read", "financial_payables:read"] as const;

export function MaintenanceExpenseOrigin({ orderId }: { readonly orderId: string }) {
  const { can } = usePermissions();
  const { context, ready } = useFinanceApiContext();
  const mayOpen = can("expense_report:read") && financePermissions.some((permission) => can(permission));
  const [link, setLink] = useState<{ orderId: string; itemId: string; context: typeof context } | null>(null);

  useEffect(() => {
    if (!ready || !mayOpen) return;
    const request = new AbortController();
    listFieldExpenses(context, { category: "maintenance", maintenanceOrderId: orderId, offset: 0, limit: 1 }, request.signal)
      .then(({ items }) => {
        const item = items[0];
        if (!request.signal.aborted) setLink(item ? { orderId, itemId: item.id, context } : null);
      })
      .catch(() => {
        if (!request.signal.aborted) setLink(null);
      });
    return () => request.abort();
  }, [context, mayOpen, orderId, ready]);

  return <DetailProp label="Origem">
    {mayOpen && link?.orderId === orderId && link.context === context
      ? <Link className="pat-link" to={`/finance?aba=gastos-de-campo&gasto=${encodeURIComponent(link.itemId)}`}>Relatório de despesas</Link>
      : "Relatório de despesas"}
  </DetailProp>;
}
