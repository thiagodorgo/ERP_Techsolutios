import { Link } from "react-router-dom";

import { DetailProp, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { apiRequest } from "../../../services/api/client";
import { useServerRead } from "../../finance/useServerRead";
import { formatBRL } from "../../fleet/fuel/fuel-logs.adapter";

type CostLine = {
  readonly sourceType: "fuel_log" | "maintenance_order" | "expense_report_item";
  readonly sourceId: string;
  readonly label: string;
  readonly amountCents?: number;
  readonly reportId?: string;
};
type WorkOrderCost = {
  readonly costCents?: number;
  readonly unpricedFuelCount?: number;
  readonly byType: readonly { readonly id: string; readonly label: string; readonly costCents?: number }[];
  readonly lines: readonly CostLine[];
};

function sourceLink(line: CostLine, permissions: readonly string[]): string | undefined {
  const record = encodeURIComponent(line.sourceId);
  if (line.sourceType === "fuel_log" && permissions.includes("fuel_logs:read") && permissions.includes("screen:fleet.fuel")) {
    return `/fleet/fuel?record=${record}`;
  }
  if (line.sourceType === "maintenance_order" && permissions.includes("maintenance_orders:read") && permissions.includes("screen:fleet.maintenance")) {
    return `/fleet/maintenance?tab=historico&record=${record}`;
  }
  if (line.sourceType === "expense_report_item" && line.reportId &&
      (permissions.includes("expense_report:read") || permissions.includes("expense_report:read_own")) &&
      ["financial_entries:read", "financial_accounts:read", "finance:read", "financial_titles:read", "financial_receivables:read", "financial_payables:read"]
        .some((permission) => permissions.includes(permission))) {
    return `/finance?${new URLSearchParams({ expenseReport: line.reportId, expenseItem: line.sourceId })}`;
  }
  return undefined;
}

export function WorkOrderFleetCost({ workOrderId, context, permissions }: {
  readonly workOrderId: string;
  readonly context: NonNullable<Parameters<typeof apiRequest>[1]>;
  readonly permissions: readonly string[];
}) {
  const { session } = useAuth();
  const scope = JSON.stringify([context.tenantId, context.branchId, session?.user.id, workOrderId, [...permissions].sort()]);
  const read = useServerRead(scope, async () => {
    const { data } = await apiRequest<{ data: WorkOrderCost }>(`/work-orders/${encodeURIComponent(workOrderId)}/fleet-cost`, context);
    if (!data || !Array.isArray(data.byType) || !Array.isArray(data.lines)) {
      throw new Error("Custo da ordem indisponível.");
    }
    return data;
  }, Boolean(context.tenantId));

  if (!context.tenantId || read.status === "forbidden") return null;
  const cost = read.stale ? null : read.data;
  const hasAmounts = typeof cost?.costCents === "number";

  return <Card title={cost && !hasAmounts ? "Composição de frota da ordem" : "Custos de frota da ordem"}>
    {read.status === "loading" ? <Skeleton lines={1} /> : null}
    {read.status === "error" ? <StatePanel embedded tone="error" title="Não foi possível consultar o custo da ordem"
      detail="Tente consultar novamente." actions={<StatePanelAction label="Tentar novamente" onClick={() => void read.refresh()} />} /> : null}
    {read.stale && read.lastUpdatedAt ? <StaleDataBanner lastUpdatedAt={read.lastUpdatedAt} onRetry={() => void read.refresh()} /> : null}
    {cost ? <>
      <div className="work-order-cost-values">
        {typeof cost.costCents === "number" ? <DetailProp label="Custo total">{formatBRL(cost.costCents / 100)}</DetailProp> : null}
        {hasAmounts ? cost.byType.map((group) => typeof group.costCents === "number" && (
          <DetailProp key={group.id} label={group.label}>{formatBRL(group.costCents / 100)}</DetailProp>
        )) : null}
      </div>
      {cost.lines.length ? <ul className="fleet-cost-bars" aria-label="Lançamentos da ordem">
        {cost.lines.map((line) => {
          const href = sourceLink(line, permissions);
          return <li className="work-order-cost-line" key={`${line.sourceType}/${line.sourceId}`}>
            {href ? <Link to={href}>{line.label}</Link> : <span>{line.label}</span>}
            {hasAmounts && typeof line.amountCents === "number" ? <span>{formatBRL(line.amountCents / 100)}</span> : null}
          </li>;
        })}
      </ul> : <p className="fleet-cost-note">Nenhum lançamento de frota nesta ordem.</p>}
      {hasAmounts && (cost.unpricedFuelCount ?? 0) > 0 ? (
        <p className="fleet-cost-note">{cost.unpricedFuelCount === 1 ? "1 abastecimento sem preço" : `${cost.unpricedFuelCount} abastecimentos sem preço`} nesta ordem.</p>
      ) : null}
    </> : null}
  </Card>;
}
