import { useState } from "react";

import { DetailProp, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { apiRequest } from "../../../../services/api/client";
import { useServerRead } from "../../../finance/useServerRead";
import { formatBRL } from "../fuel-logs.adapter";

type Period = { readonly from?: string; readonly to?: string };

type FleetConsumption = {
  readonly costCents: number;
  readonly recoveredCents: number;
  readonly netCents: number;
  readonly unpricedFuelCount: number;
  readonly groups: readonly unknown[];
};

export function FleetConsumptionPanel(period: Period) {
  const { permissions } = usePermissions();
  const { activeContext } = useTenantContext();
  const { session } = useAuth();
  if (!activeContext || !session || !permissions.includes("fuel_logs:read") || !permissions.includes("screen:fleet.fuel")) return null;

  return <FleetConsumptionSection key={JSON.stringify([activeContext.tenantId, activeContext.branchId, session.user.id])}
    {...period} />;
}

function FleetConsumptionSection({ from, to }: Period) {
  const [open, setOpen] = useState(false);
  const { activeContext } = useTenantContext();
  const { session } = useAuth();
  const scope = JSON.stringify([activeContext?.tenantId, activeContext?.branchId, session?.user.id, from, to]);

  const read = useServerRead(scope, async () => {
    const query = new URLSearchParams();
    if (from) query.set("from", from);
    if (to) query.set("through", to);
    const search = query.toString();
    const response = await apiRequest<{ data: FleetConsumption }>(
      search ? `/fuel-logs/fleet-consumption?${search}` : "/fuel-logs/fleet-consumption",
      {
        token: session?.accessToken,
        tenantId: activeContext?.tenantId,
        branchId: activeContext?.branchId,
        role: activeContext?.role,
        permissions: activeContext?.permissions,
      },
    );
    const data = response.data;
    if (!data || !Array.isArray(data.groups) ||
        ![data.costCents, data.recoveredCents, data.netCents, data.unpricedFuelCount].every(Number.isSafeInteger)) {
      throw new Error("Resumo de custos indisponível.");
    }
    return data;
  }, open);

  return <section className="page-stack" aria-label="Consulta de custos da frota">
    <Button variant="secondary" aria-label="Custos da frota" aria-expanded={open} style={{ justifySelf: "start" }} onClick={() => setOpen((value) => !value)}>
      Custos da frota
    </Button>
    {open ? <Card title="Resumo dos custos da frota">
      <p>Considera o período escolhido e os pátios do seu perfil. Os demais filtros da página não alteram este resumo.</p>
      {read.status === "loading" ? <Skeleton lines={3} /> : null}
      {read.status === "forbidden" ? (
        <StatePanel embedded tone="forbidden" title="Acesso aos custos indisponível" detail="Seu perfil não pode consultar este resumo." />
      ) : null}
      {read.status === "error" ? (
        <StatePanel embedded tone="error" title="Não foi possível carregar os custos da frota" detail="Confira a conexão ou o período e tente de novo."
          actions={<StatePanelAction label="Tentar novamente" onClick={() => void read.refresh()} />} />
      ) : null}
      {read.stale && read.lastUpdatedAt ? <StaleDataBanner lastUpdatedAt={read.lastUpdatedAt} onRetry={() => void read.refresh()} /> : null}
      {read.data ? <FleetConsumptionTotals data={read.data} /> : null}
    </Card> : null}
  </section>;
}

function FleetConsumptionTotals({ data }: { readonly data: FleetConsumption }) {
  const { costCents, recoveredCents, netCents, groups, unpricedFuelCount } = data;
  if (!groups.length && !unpricedFuelCount && !costCents && !recoveredCents && !netCents) {
    return <StatePanel embedded tone="empty" title="Nenhum custo da frota neste período" detail="Escolha outro período para consultar." />;
  }
  return <>
    <div className="form-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))" }}>
      <DetailProp label="Custo total">{formatBRL(costCents / 100)}</DetailProp>
      <DetailProp label="Valores recuperados">{formatBRL(recoveredCents / 100)}</DetailProp>
      <DetailProp label="Custo líquido">{formatBRL(netCents / 100)}</DetailProp>
    </div>
    {unpricedFuelCount > 0 ? <Alert title="Abastecimentos sem preço">
      {unpricedFuelCount === 1 ? "1 abastecimento sem preço" : `${unpricedFuelCount} abastecimentos sem preço`} no período.
    </Alert> : null}
  </>;
}
