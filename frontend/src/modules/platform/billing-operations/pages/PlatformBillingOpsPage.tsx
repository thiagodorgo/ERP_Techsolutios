import { usePaletteSource } from "../../../../components/command-palette/sources";
import { RefreshCw, Scale } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { PlatformVehicleCollectionPage } from "./VehicleCollectionPage";

import { PageHeader, StatePanel, StaleDataBanner } from "../../../../components/patterns";
import { Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { SingleDesignNotice } from "../../../appearance";
import { billingOpsAccess, type BillingOpsAccess } from "../billing-ops.access";
import { buildBillingOpsView, clearTarget, INITIAL_UI, selectTarget, toggleRow, type BillingOpsUi, type BillingOpsView, type Row } from "../billing-ops.state";
import { currentMonthInSaoPaulo, shiftMonth, todayInSaoPaulo } from "../billing-ops.service";
import type { BillingOpsData } from "../billing-ops.types";
import { useBillingOps, type DetailReading } from "../useBillingOps";
import { useBillingOpsActions } from "../useBillingOpsActions";
import { BillingOpsDialogs, type DialogAction } from "../components/BillingOpsDialogs";
import { ProviderPanel } from "../components/ProviderPanel";
import { ReconciliationsDialog } from "../components/ReconciliationsDialog";
import { BillingOpsViewA } from "../views/BillingOpsViewA";
import { BillingOpsViewB } from "../views/BillingOpsViewB";
import { BillingOpsViewC } from "../views/BillingOpsViewC";
import { type BillingOpsViewProps } from "../views/billingOps.shared";

// A rota de Cobrança usa o desenho A. Os outros desenhos permanecem disponíveis para a comparação das funções.

const VIEWS: Readonly<Record<string, ComponentType<BillingOpsViewProps>>> = { A: BillingOpsViewA, B: BillingOpsViewB, C: BillingOpsViewC };

function StateHeader() {
  return <PageHeader kicker="Plataforma · cobrança das organizações" title="Cobrança" subtitle="Demonstrativos, cobranças, notas e canal das organizações" />;
}



export function LoadingScreen() {
  return (
    <div className="cb-view" aria-busy="true">
      <StateHeader />
      <div className="cb-loading">
        <Skeleton lines={8} />
      </div>
    </div>
  );
}

export type BillingOpsScreenProps = {
  readonly data: BillingOpsData;
  readonly model: BillingOpsView;
  readonly access: BillingOpsAccess;
  readonly appearance: string;
  readonly details: Readonly<Record<string, DetailReading>>;
  readonly channelPanel: ReactNode;
  readonly handlers: Omit<BillingOpsViewProps, "model" | "access" | "details" | "channelPanel">;
};

/** Os estados que tomam a tela inteira, separados do hook para serem renderizáveis no teste. */
export function PlatformBillingOpsScreen({ data, model, access, appearance, details, channelPanel, handlers }: BillingOpsScreenProps) {
  if (!access.read || data.listState === "forbidden") {
    return (
      <div className="cb-view">
        <StateHeader />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para ver a cobrança das organizações." />
      </div>
    );
  }
  if (data.listState === "loading") return <LoadingScreen />;
  if (data.listState === "failed") {
    return (
      <div className="cb-view">
        <StateHeader />
        <StatePanel tone="error" title="Não foi possível carregar a cobrança" detail="A lista de organizações não respondeu. Nenhum número é exibido enquanto não houver resposta confirmada." actions={<> <button type="button" className="pat-btn pat-btn--primary" onClick={handlers.onRefresh}>
            <RefreshCw size={14} aria-hidden="true" />
            Tentar de novo
          </button> </>} />
      </div>
    );
  }
  const View = VIEWS[appearance] ?? BillingOpsViewA;
  return (
    <>
      {data.stale ? (
        <div className="cb-stale">
          <StaleDataBanner lastUpdatedAt={data.readAt} onRetry={handlers.onRefresh} />
          <p className="cb-card__hint">A atualização falhou e nada foi alterado. Os valores são da última consulta.</p>
        </div>
      ) : null}
      <View model={model} access={access} details={details} channelPanel={channelPanel} {...handlers} />
    </>
  );
}

/** O mês inicial: o do link (`?mes=AAAA-MM`, vindo do Cloud Billing) ou o mês do último fechamento (o anterior ao corrente). */
export function initialMonth(param: string | null, currentMonth: string): string {
  return param && /^\d{4}-(0[1-9]|1[0-2])$/.test(param) && param <= currentMonth ? param : shiftMonth(currentMonth, -1);
}

function BillingOpsContent() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { permissions } = usePermissions();
  const access = useMemo(() => billingOpsAccess(permissions), [permissions]);
  const currentMonth = currentMonthInSaoPaulo();
  const today = todayInSaoPaulo();
  const [month, setMonth] = useState(() => initialMonth(params.get("mes"), currentMonth));
  const [ui, setUi] = useState<BillingOpsUi>(() => {
    const org = params.get("org");
    return org ? { ...INITIAL_UI, alvo: `org:${org}` } : INITIAL_UI;
  });
  const [serverOff, setServerOff] = useState<boolean | null>(null);
  const [dialog, setDialog] = useState<DialogAction | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const reading = useBillingOps(access);
  const actions = useBillingOpsActions(access);
  const model = useMemo(() => buildBillingOpsView({ data: reading.data, month, ui, today, currentMonth, serverOff }), [reading.data, month, ui, today, currentMonth, serverOff]);

  const searchStatements = useCallback((term: string) => {
    const query = term.trim().toLocaleLowerCase("pt-BR");
    return model.monthRows
      .filter(({ org }) => org.name.toLocaleLowerCase("pt-BR").includes(query))
      .map(({ key, org }) => ({
        id: key,
        label: org.name,
        open: () => setUi((current) => ({ ...clearTarget(current), aberta: key })),
      }));
  }, [model.monthRows]);
  usePaletteSource(access.read && reading.data.listState === "ok" ? searchStatements : null);

  // A linha que abre lê o detalhe e as cobranças do demonstrativo (uma vez; depois de uma escrita, de novo).
  const openRow = model.rows.find((row) => row.key === ui.aberta) ?? null;
  const { loadDetail, details } = reading;
  useEffect(() => {
    if (openRow && !details[openRow.statement.id]) void loadDetail(openRow.org.id, openRow.statement.id);
  }, [openRow, details, loadDetail]);

  const afterStatementWrite = (row: Row) => {
    void reading.rereadOrganization(row.org.id);
    void loadDetail(row.org.id, row.statement.id);
  };

  const handlers: BillingOpsScreenProps["handlers"] = {
    onTarget: (key) => {
      if (key.startsWith("mes:")) setMonth(key.slice(4));
      else setUi((current) => selectTarget(current, key));
    },
    onToggleRow: (key) => setUi((current) => toggleRow(current, key)),
    onClearTarget: () => setUi((current) => clearTarget(current)),
    onMonth: (next) => {
      setMonth(next);
      setUi((current) => ({ ...current, aberta: null }));
    },
    onRefresh: () => void reading.reload(),
    onRetryOrg: (orgId) => void reading.rereadOrganization(orgId),
    onRetryDetail: (row) => void loadDetail(row.org.id, row.statement.id),
    onDialog: setDialog,
    onOpenOrg: (orgId) => navigate(`/platform/tenants/${encodeURIComponent(orgId)}`),
  };

  const channelPanel = (
    <ProviderPanel
      channel={model.channel}
      actions={actions}
      onDialog={setDialog}
      onClose={() => setUi((current) => ({ ...current, canal: false }))}
      onReread={() => void reading.rereadProviders()}
      onServerOff={() => setServerOff(true)}
    />
  );

  const dialogKey = dialog ? `${dialog.kind}:${"row" in dialog ? dialog.row.key : dialog.provider.provider}` : "nenhuma";
  return (
    <>
      {access.read ? (
        <div className="cobranca-atalhos">
          <Link className="pat-btn" to="/platform/billing?veiculos=relatorio">Margem de veículos</Link>
          <button type="button" className="pat-btn" onClick={() => setReconciling(true)}>
            <Scale size={14} aria-hidden="true" />
            Conferência de tarifas
          </button>
        </div>
      ) : null}
      {reconciling ? (
        <ReconciliationsDialog canDecide={access.settle} canReadOrganizations={access.readTenants} onClose={() => setReconciling(false)} />
      ) : null}
      <PlatformBillingOpsScreen data={reading.data} model={model} access={access} appearance="A" details={details} channelPanel={channelPanel} handlers={{ ...handlers, notice: <SingleDesignNotice screenKey="platform-billing" /> }} />
      <BillingOpsDialogs
        key={dialogKey}
        dialog={dialog}
        actions={actions}
        today={today}
        channelOff={model.channel.state === "ok" ? !model.channel.on : null}
        invoiceOff={model.channel.state === "ok" ? model.channel.invoice?.enabled !== true : null}
        serverOff={serverOff}
        onClose={() => setDialog(null)}
        onStatementDone={afterStatementWrite}
        onProviderDone={() => void reading.rereadProviders()}
        onSeeChannel={() => {
          setDialog(null);
          setUi((current) => ({ ...current, canal: true }));
        }}
        onOpen={setDialog}
      />
    </>
  );
}

export function PlatformBillingOpsPage() {
  const [params] = useSearchParams();
  return params.has("veiculos") ? <PlatformVehicleCollectionPage /> : <BillingOpsContent />;
}

export default PlatformBillingOpsPage;
