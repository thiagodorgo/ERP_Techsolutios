import { Banknote, ChevronDown, ChevronUp, Receipt, Wallet } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { KpiStatCard, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Select, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { apiRequest } from "../../../../services/api/client";
import { useServerRead } from "../../../finance/useServerRead";
import { formatBRL } from "../fuel-logs.adapter";

type Period = { readonly from?: string; readonly to?: string };
type PanelProps = Period & {
  readonly onVehicle?: (id: string) => void;
  readonly onYard?: (id: string) => void;
  readonly onFuel?: () => void;
  readonly showUnpriced?: boolean;
  readonly onUnpriced?: (ids: readonly string[]) => void;
};
const NO_UNPRICED: readonly string[] = [];
type CostBar = { readonly id: string | null; readonly label: string; readonly costCents: number };

type FleetConsumption = {
  readonly costCents: number;
  readonly recoveredCents: number;
  readonly netCents: number;
  readonly unpricedFuelCount: number;
  readonly groups: readonly unknown[];
  readonly byType?: readonly CostBar[];
  readonly byVehicle?: readonly CostBar[];
  readonly byYard?: readonly CostBar[];
  readonly unpricedFuelIds?: readonly string[];
};

export function FleetConsumptionPanel(props: PanelProps) {
  const { permissions } = usePermissions();
  const { activeContext } = useTenantContext();
  const { session } = useAuth();
  if (!activeContext || !session || !permissions.includes("fuel_logs:read") || !permissions.includes("screen:fleet.fuel")) return null;

  return <FleetConsumptionSection key={JSON.stringify([activeContext.tenantId, activeContext.branchId, session.user.id])}
    {...props} />;
}

function FleetConsumptionSection({ from, to, onVehicle, onYard, onFuel, showUnpriced, onUnpriced }: PanelProps) {
  const [open, setOpen] = useState(false);
  const [dimension, setDimension] = useState<"vehicle" | "yard">("vehicle");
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
  }, open || Boolean(showUnpriced));

  useEffect(() => {
    if (showUnpriced) onUnpriced?.(read.data?.unpricedFuelIds ?? NO_UNPRICED);
  }, [showUnpriced, onUnpriced, read.data]);

  return <section aria-label="Consulta de custos da frota">
    <Card title="Custos da frota" action={
      <Button variant="ghost" size="sm" aria-label="Custos da frota" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? <>Recolher <ChevronUp size={16} aria-hidden /></> : <>Mostrar <ChevronDown size={16} aria-hidden /></>}
      </Button>
    }>
    {open ? <>
      {read.status === "loading" ? <Skeleton lines={3} /> : null}
      {read.status === "forbidden" ? (
        <StatePanel embedded tone="forbidden" title="Acesso aos custos indisponível" detail="Seu perfil não pode consultar este resumo." />
      ) : null}
      {read.status === "error" ? (
        <StatePanel embedded tone="error" title="Não foi possível carregar os custos da frota" detail="Confira a conexão ou o período e tente de novo."
          actions={<StatePanelAction label="Tentar novamente" onClick={() => void read.refresh()} />} />
      ) : null}
      {read.stale && read.lastUpdatedAt ? <StaleDataBanner lastUpdatedAt={read.lastUpdatedAt} onRetry={() => void read.refresh()} /> : null}
      {read.data ? <FleetConsumptionTotals data={read.data} period={{ from, to }} dimension={dimension}
        onDimension={setDimension} onVehicle={onVehicle} onYard={onYard} onFuel={onFuel} /> : null}
    </> : null}
    </Card>
  </section>;
}

function FleetConsumptionTotals({ data, period, dimension, onDimension, onVehicle, onYard, onFuel }: {
  readonly data: FleetConsumption;
  readonly period: Period;
  readonly dimension: "vehicle" | "yard";
  readonly onDimension: (value: "vehicle" | "yard") => void;
} & Omit<PanelProps, keyof Period>) {
  const { costCents, recoveredCents, netCents, groups, unpricedFuelCount, unpricedFuelIds } = data;
  if (!groups.length && !unpricedFuelCount && !costCents && !recoveredCents && !netCents) {
    return <StatePanel embedded tone="empty" title="Nenhum custo da frota neste período" detail="Escolha outro período para consultar." />;
  }
  const unpricedQuery = new URLSearchParams({ pricing: "unpriced", ...(period.from ? { from: period.from } : {}), ...(period.to ? { to: period.to } : {}) });
  return <>
    <div className="pat-kpi-row pat-kpi-row--3 fleet-cost-kpis">
      <KpiStatCard icon={Receipt} value={formatBRL(costCents / 100)} label="Custo total" />
      <KpiStatCard icon={Banknote} value={formatBRL(recoveredCents / 100)} label="Recuperado" />
      <KpiStatCard icon={Wallet} value={formatBRL(netCents / 100)} label="Custo líquido" />
    </div>
    <div className="fleet-cost-charts">
      <Card title="Por tipo">
        <CostBars bars={data.byType ?? []} onSelect={(id) => id === "fuel_log" ? onFuel : undefined} />
      </Card>
      <Card title={dimension === "vehicle" ? "Por viatura" : "Por pátio"} action={
        <Select aria-label="Agrupar custos por" value={dimension} onChange={(event) => onDimension(event.target.value === "yard" ? "yard" : "vehicle")}>
          <option value="vehicle">Viatura</option>
          <option value="yard">Pátio</option>
        </Select>
      }>
        <CostBars bars={(dimension === "vehicle" ? data.byVehicle : data.byYard) ?? []}
          onSelect={(id) => dimension === "vehicle" ? onVehicle && (() => onVehicle(id)) : onYard && (() => onYard(id))} />
      </Card>
    </div>
    {unpricedFuelCount > 0 ? <p className="fleet-cost-note">
      {unpricedFuelCount === 1 ? "1 abastecimento sem preço" : `${unpricedFuelCount} abastecimentos sem preço`} no período.
      {unpricedFuelIds?.length ? <> <Link to={`/fleet/fuel?${unpricedQuery}`}>Ver lançamentos sem preço</Link></> : null}
    </p> : null}
  </>;
}

function CostBars({ bars, onSelect }: { readonly bars: readonly CostBar[]; readonly onSelect: (id: string) => (() => void) | undefined }) {
  if (!bars.length) return <p className="fleet-cost-note">Sem custos neste agrupamento.</p>;
  const max = Math.max(1, ...bars.map((bar) => bar.costCents));
  return <ul className="fleet-cost-bars">
    {bars.map(({ id, label, costCents }) => {
      const select = id === null ? undefined : onSelect(id);
      const contents = <>
        <span>{label}</span>
        <span className="fleet-cost-bars__track" aria-hidden="true">
          <span style={{ inlineSize: `${100 * costCents / max}%` }} />
        </span>
        <span>{formatBRL(costCents / 100)}</span>
      </>;
      return <li key={id ?? ""}>{select
        ? <button type="button" className="fleet-cost-bars__row" onClick={select}>{contents}</button>
        : <div className="fleet-cost-bars__row">{contents}</div>}</li>;
    })}
  </ul>;
}
