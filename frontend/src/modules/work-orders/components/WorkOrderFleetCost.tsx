import { DetailProp, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { apiRequest } from "../../../services/api/client";
import { useServerRead } from "../../finance/useServerRead";
import { formatBRL } from "../../fleet/fuel/fuel-logs.adapter";

type WorkOrderCost = { readonly costCents: number; readonly unpricedFuelCount: number };

export function WorkOrderFleetCost({ workOrderId, context, showUnpriced }: {
  readonly workOrderId: string;
  readonly context: NonNullable<Parameters<typeof apiRequest>[1]>;
  readonly showUnpriced: boolean;
}) {
  const { session } = useAuth();
  const scope = JSON.stringify([context.tenantId, context.branchId, session?.user.id, workOrderId]);
  const read = useServerRead(scope, async () => {
    const { data } = await apiRequest<{ data: WorkOrderCost }>(`/work-orders/${encodeURIComponent(workOrderId)}/fleet-cost`, context);
    if (!data || !Number.isSafeInteger(data.costCents) || !Number.isSafeInteger(data.unpricedFuelCount)) {
      throw new Error("Custo da ordem indisponível.");
    }
    return data;
  }, Boolean(context.tenantId));

  if (!context.tenantId || read.status === "forbidden") return null;

  return <Card title="Custos de frota da ordem">
    {read.status === "loading" ? <Skeleton lines={1} /> : null}
    {read.status === "error" ? <StatePanel embedded tone="error" title="Não foi possível consultar o custo da ordem"
      detail="Tente consultar novamente." actions={<StatePanelAction label="Tentar novamente" onClick={() => void read.refresh()} />} /> : null}
    {read.stale && read.lastUpdatedAt ? <StaleDataBanner lastUpdatedAt={read.lastUpdatedAt} onRetry={() => void read.refresh()} /> : null}
    {read.data ? <>
      <DetailProp label="Custo total">{formatBRL(read.data.costCents / 100)}</DetailProp>
      {showUnpriced && read.data.unpricedFuelCount > 0 ? (
        <p>{read.data.unpricedFuelCount === 1 ? "1 abastecimento sem preço" : `${read.data.unpricedFuelCount} abastecimentos sem preço`} nesta ordem.</p>
      ) : null}
    </> : null}
  </Card>;
}
