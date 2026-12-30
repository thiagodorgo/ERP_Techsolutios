import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import "../vehicle-collection.css";

import { PageHeader } from "../../../../components/patterns";
import { Skeleton, Tabs } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useAuth } from "../../../../providers/AuthProvider";
import { canManageVehiclePayments } from "../billing-ops.access";
import { listBillingOrganizations } from "../billing-ops.service";
import { VehicleConnectPanel } from "../components/VehicleConnectPanel";
import { VehicleMarginalReport } from "../components/VehicleMarginalReport";
import {
  readVehicleConfiguration, readVehicleMarginReport,
  type VehicleConfiguration, type VehicleEnvironment, type VehicleMarginReport,
} from "../vehicle-collection.service";

type Reading<T> = { status: "loading" } | { status: "failed" } | { status: "ready"; data: T };

function LoadCard<T>({ state, retry, children }: {
  state: Reading<T>;
  retry: () => void;
  children: (data: T) => ReactNode;
}) {
  if (state.status === "loading") return <div className="cb-loading" aria-busy="true"><Skeleton lines={8} /></div>;
  if (state.status === "failed") return <div className="cb-state" role="alert">
    <p>Não foi possível carregar os dados.</p>
    <button type="button" className="pat-btn" onClick={retry}>Tentar de novo</button>
  </div>;
  return children(state.data);
}

function useVehicleReading<T>(read: (signal: AbortSignal) => Promise<T>, identity: string) {
  const [state, setState] = useState<Reading<T>>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    read(request.signal).then((data) => {
      if (!request.signal.aborted) setState({ status: "ready", data });
    }).catch(() => {
      if (!request.signal.aborted) setState({ status: "failed" });
    });
    return () => request.abort();
  // A leitura é isolada à identidade da tela. Atualizar o conteúdo não reinicia o efeito.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retry, identity]);
  return { state, refresh: () => setRetry((value) => value + 1) };
}

function Configuration({ tenantId, organization, environment, onEnvironment, toolbar, actions }: {
  tenantId: string;
  organization: string;
  environment: VehicleEnvironment;
  onEnvironment: (environment: VehicleEnvironment) => void;
  toolbar: ReactNode;
  actions?: ReactNode;
}) {
  const reading = useVehicleReading<VehicleConfiguration>((signal) => readVehicleConfiguration(tenantId, environment, signal), tenantId + ":" + environment);
  return <LoadCard state={reading.state} retry={reading.refresh}>
    {(data) => <VehicleConnectPanel configuration={data} tenantId={tenantId} organization={organization} toolbar={toolbar} actions={actions}
      onEnvironment={onEnvironment} onReread={reading.refresh} />}
  </LoadCard>;
}

function Report({ tenantId, organization, showValues, toolbar, actions }: {
  tenantId: string | null;
  organization: string;
  showValues: boolean;
  toolbar?: ReactNode;
  actions?: ReactNode;
}) {
  const reading = useVehicleReading<VehicleMarginReport>((signal) => readVehicleMarginReport(tenantId, signal), tenantId ?? "me");
  return <LoadCard state={reading.state} retry={reading.refresh}>
    {(data) => <VehicleMarginalReport report={data} organization={organization} showValues={showValues} toolbar={toolbar} actions={actions} />}
  </LoadCard>;
}

export function PlatformVehicleCollectionPage() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const canConfigure = canManageVehiclePayments(can("platform:payout-share:manage"), session?.user.backendRoles);
  const canReport = can("platform:billing:read");
  const canList = can("platform:tenants:read");
  const [params, setParams] = useSearchParams();
  const section = params.get("veiculos") === "configuracao" && canConfigure ? "configuracao" : "relatorio";
  const [environment, setEnvironment] = useState<VehicleEnvironment>("test");
  const options = useVehicleReading(async () => canList ? listBillingOrganizations() : [], canList ? "listar" : "sem-lista");
  const tenantId = params.get("empresa") ?? "";
  const allowedTabs = [
    ...(canReport ? [{ id: "relatorio", label: "Margem de veículos" }] : []),
    ...(canConfigure ? [{ id: "configuracao", label: "Configuração" }] : []),
  ];
  const current = section === "relatorio" && !canReport && canConfigure ? "configuracao" : section;
  const setParameter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next);
  };
  const tabs = <Tabs tabs={allowedTabs} active={current} onChange={(value) => setParameter("veiculos", value)} />;
  if (!canReport && !canConfigure) return <p role="alert">Acesso não permitido.</p>;
  return <LoadCard state={options.state} retry={options.refresh}>
    {(orgs) => {
      const organization = orgs.find(({ id }) => id === tenantId);
      const actions = <div className="vehicle-collection-choice">
          <Link className="pat-btn" to="/platform/billing">Voltar</Link>
          {canList ? <label>Empresa{" "}<select className="ui-input" value={tenantId} onChange={(event) => setParameter("empresa", event.target.value)}>
            <option value="">Selecione</option>
            {orgs.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select></label> : null}
        </div>;
      return <>
        {!tenantId || (canList && !organization) ? <PageHeader kicker="COBRANÇA" title="Pagamento de veículos" actions={actions}
          subtitle={canList ? "Selecione a empresa para consultar a cobrança." : "Abra a consulta a partir de uma empresa."} /> :
          current === "configuracao" && canConfigure ? <Configuration key={`${tenantId}:${environment}`} tenantId={tenantId}
            organization={organization?.name ?? "Empresa selecionada"} environment={environment} onEnvironment={setEnvironment} toolbar={tabs} actions={actions} /> :
            canReport ? <Report key={tenantId} tenantId={tenantId} organization={organization?.name ?? "Empresa selecionada"} showValues toolbar={tabs} actions={actions} /> : null}
      </>;
    }}
  </LoadCard>;
}

export function TenantVehicleCollectionPage() {
  const { activeContext, permissions } = usePermissions();
  if (!activeContext) return <p role="alert">Selecione uma empresa.</p>;
  return <Report key={activeContext.tenantId} tenantId={null} organization={activeContext.tenantName} showValues={permissions.includes("reports:money:read")} />;
}
