import { AlertTriangle, Inbox, Lock, RefreshCw } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { Alert, Skeleton } from "../../../../components/ui";
import type { LegacyCutoverData, RollbackCurrent } from "../legacy-cutover.types";
import { buildLegacyCutoverModel } from "../legacy-cutover.types";
import { useLegacyCutover } from "../useLegacyCutover";
import { LegacyRollbackDialog } from "../components/LegacyRollbackDialog";

const STATUS_LABELS: Readonly<Record<string, string>> = {
  REQUESTED: "Solicitada",
  PLATFORM_APPROVED: "Plataforma aprovou",
  GROUP_APPROVED: "Grupo aprovou",
  FINANCE_APPROVED: "Financeiro aprovou",
  PREOPEN_READY: "Pronta para executar",
  PREOPEN_EXECUTED: "Executada antes da abertura",
  LEGACY_REOPEN_AUTHORIZED: "Reabertura do antigo autorizada",
  LEGACY_REOPEN_CONFIRMED: "Reabertura do antigo confirmada",
  WRITES_FROZEN: "Escritas congeladas",
  EVENTS_CAPTURED: "Fatos capturados",
  REENTRY_PENDING: "Aguardando destinos",
  REENTRY_CONFIRMED: "Destinos confirmados",
  RECONCILED: "Conciliação verde",
  FINALIZED: "Volta concluída",
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

export type LegacyCutoverScreenProps = {
  readonly loading: boolean;
  readonly data: LegacyCutoverData;
  readonly onRetry: () => void;
  readonly onRefresh: () => void;
  readonly onOpenDetails: () => void;
  readonly dialog: ReactNode;
};

function StateHeader() {
  return (
    <div className="pat-page-header">
      <div className="pat-page-header__lead">
        <div className="pat-page-header__kicker">Plataforma · virada</div>
        <h1 className="pat-page-header__title">Acompanhamento da volta</h1>
        <p className="pat-page-header__subtitle">Estado da volta por organização, captura e reentrada</p>
      </div>
    </div>
  );
}

function StatePanel({ icon, tone, title, detail, children }: {
  readonly icon: ReactNode; readonly tone: "danger" | "info";
  readonly title: string; readonly detail: string; readonly children?: ReactNode;
}) {
  return (
    <section className={`cb-state cb-state--${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <span className="cb-state__icon" aria-hidden="true">{icon}</span>
      <div className="cb-state__title">{title}</div>
      <div className="cb-state__detail">{detail}</div>
      {children}
    </section>
  );
}

function LoadingScreen() {
  return (
    <div className="cb-view" aria-busy="true">
      <StateHeader />
      <div className="cb-loading"><Skeleton lines={8} /></div>
    </div>
  );
}

function CurrentSummary({ current, onOpenDetails, onRefresh }: {
  readonly current: RollbackCurrent; readonly onOpenDetails: () => void; readonly onRefresh: () => void;
}) {
  const { state, events, pending } = current;
  const confirmedDecisions = events.filter((event) => event.decision === "KEEP_ERP_CONFIRMED");
  return (
    <div className="cb-view">
      <StateHeader />
      <section className="lc-summary">
        <div className="lc-summary__line">
          <span className="lc-summary__label">Fase</span>
          <span className="lc-summary__value">{state.phase === "BEFORE_OPEN" ? "Antes da abertura" : "Depois da abertura"}</span>
        </div>
        <div className="lc-summary__line">
          <span className="lc-summary__label">Estado</span>
          <span className="lc-summary__value" data-status={state.status}>{statusLabel(state.status)}</span>
        </div>
        <div className="lc-summary__line">
          <span className="lc-summary__label">Fatos capturados / confirmados</span>
          <span className="lc-summary__value" data-captured={`${state.captured}/${state.confirmed}`}>{state.captured} / {state.confirmed}</span>
        </div>
        {confirmedDecisions.length > 0 ? (
          <div className="lc-summary__line">
            <span className="lc-summary__label">Efeitos confirmados sem reemissão</span>
            <span className="lc-summary__value">{confirmedDecisions.length}</span>
          </div>
        ) : null}
      </section>
      {pending ? (
        <Alert title="A volta está bloqueada" tone="warning">
          <span data-pending={pending.code}>{pending.message}</span>
        </Alert>
      ) : null}
      {current.operationsUnavailableForOperator ? (
        <Alert title="Operação indisponível" tone="info">
          A operação desta volta ainda não está liberada para execução neste ambiente.
        </Alert>
      ) : null}
      <p className="lc-actions">
        <button type="button" className="pat-btn pat-btn--primary" onClick={onOpenDetails}>
          Ver detalhes da volta
        </button>
        <button type="button" className="pat-btn" onClick={onRefresh} data-refresh="true">
          <RefreshCw size={14} aria-hidden="true" /> Atualizar
        </button>
      </p>
    </div>
  );
}

/** O corpo renderizável sem hook, para o teste cobrir todos os estados mandatórios. */
export function LegacyCutoverScreen({ loading, data, onRetry, onRefresh, onOpenDetails, dialog }: LegacyCutoverScreenProps) {
  if (loading) return <LoadingScreen />;
  const model = buildLegacyCutoverModel(data);
  const retry = (
    <button type="button" className="pat-btn pat-btn--primary" onClick={onRetry}>
      <RefreshCw size={14} aria-hidden="true" /> Tentar de novo
    </button>
  );
  if (model.kind === "forbidden") {
    return (
      <div className="cb-view">
        <StateHeader />
        <StatePanel icon={<Lock size={26} />} tone="danger" title="Acesso não permitido" detail="Seu perfil não tem permissão para ver o acompanhamento da volta." />
      </div>
    );
  }
  if (model.kind === "error") {
    return (
      <div className="cb-view">
        <StateHeader />
        <StatePanel icon={<AlertTriangle size={26} />} tone="danger" title="Não foi possível carregar o estado da volta" detail="Nenhum estado é exibido enquanto não houver resposta confirmada.">
          {retry}
        </StatePanel>
      </div>
    );
  }
  if (model.kind === "empty") {
    return (
      <div className="cb-view">
        <StateHeader />
        <StatePanel icon={<Inbox size={26} />} tone="info" title="Nenhuma volta em andamento" detail="Quando houver uma volta desta organização, o estado aparece aqui." />
      </div>
    );
  }
  return (
    <>
      {model.stale ? (
        <div className="cb-stale">
          <Alert title="Dados desatualizados" tone="warning">A atualização falhou. O último estado confirmado continua na tela.</Alert>
        </div>
      ) : null}
      <CurrentSummary current={model.current} onOpenDetails={onOpenDetails} onRefresh={onRefresh} />
      {dialog}
    </>
  );
}

export function LegacyCutoverPage() {
  const { data, loading, refresh } = useLegacyCutover();
  const [open, setOpen] = useState(false);
  const current = data.current;
  const dialog = useMemo(
    () => (current ? <LegacyRollbackDialog open={open} current={current} onClose={() => setOpen(false)} /> : null),
    [current, open],
  );
  return (
    <LegacyCutoverScreen
      loading={loading}
      data={data}
      onRetry={() => void refresh()}
      onRefresh={() => void refresh(true)}
      onOpenDetails={() => setOpen(true)}
      dialog={dialog}
    />
  );
}

export default LegacyCutoverPage;