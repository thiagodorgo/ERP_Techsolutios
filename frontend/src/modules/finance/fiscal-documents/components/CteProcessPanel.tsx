import { StatePanel } from "../../../../components/patterns";
import { CircleCheck, FileText, FileX2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { DenseTable } from "../../../../components/dense-list";
import { DetailProp, KpiStatCard, StaleDataBanner, StatusPill, FilterChip } from "../../../../components/patterns";
import { Modal, Skeleton } from "../../../../components/ui";
import { formatMoney } from "../../../../lib/format-money";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useFinanceApiContext } from "../../accounts/useFinancialAccounts";
import { useServerRead } from "../../useServerRead";
import { CteTransportDialog, type CteTransportSuggestions } from "./CteTransportDialog";
import { loadCteTransportConfirmation, cteCancellationError, cteCancellationUncertain, listCteForProcess, requestCteCancellation, type CteRow } from "../cte-process.service";
import { FISCAL_READ_PERMISSION, FISCAL_SITUATION, formatDateTime, newClientActionId } from "../fiscal-documents.labels";

const indicators = [
  { key: "all", icon: FileText, hint: "Documentos deste processo" },
  { key: "CONFIRMED", icon: CircleCheck, hint: "Com emissão confirmada" },
  { key: "CANCELLED", icon: FileX2, hint: "Com cancelamento confirmado" },
] as const;

type Filter = "all" | CteRow["status"];

const filterLabels: Readonly<Record<Filter, string>> = {
  all: "Todos",
  DRAFT: "Na fila de envio",
  PROCESSING: "Em processamento",
  UNKNOWN: "Sem confirmação",
  CONFIRMED: "Emitidos",
  REJECTED: "Rejeitados",
  CANCELLED: "Cancelados",
};

const columns = [
  { key: "number", header: "Número", tabular: true, render: (row: CteRow) => row.number },
  { key: "status", header: "Situação", render: (row: CteRow) => <CteStatusPill row={row} /> },
  { key: "issuedAt", header: "Data de emissão", render: (row: CteRow) => formatDateTime(row.issuedAt) },
];

function CteStatusPill({ row }: { readonly row: CteRow }) {
  const tone = FISCAL_SITUATION[row.status];
  const label = row.status === "CONFIRMED" ? "Emitido" : row.status === "REJECTED" ? "Rejeitado"
    : row.status === "CANCELLED" ? "Cancelado" : tone.label;
  return <StatusPill sm label={label} bg={tone.bg} fg={tone.fg} />;
}

function formatCteAmount({ details }: CteRow) {
  return formatMoney(details?.totalAmount, details?.currency ?? undefined);
}

export function CteProcessPanel({ processId, yardId, originCity, destinationCity }: CteTransportSuggestions & {
  readonly processId: string;
  readonly yardId: string | null;
}) {
  const { context, ready } = useFinanceApiContext();
  const { session } = useAuth();
  const { permissions } = usePermissions();
  const canRead = permissions.includes(FISCAL_READ_PERMISSION);
  const canConfirm = !!yardId && permissions.includes("fiscal_documents:issue")
    && permissions.includes("screen:patios:processo:cte");
  if (!canRead && !canConfirm) return null;
  const scope = JSON.stringify([session?.user.id, context.tenantId, context.branchId, context.role, context.permissions, processId, yardId]);
  return <CteProcessContent key={scope} scope={scope} processId={processId} context={context} ready={ready}
    canRead={canRead} canCancel={permissions.includes("fiscal_documents:cancel")}
    canConfirm={canConfirm} suggestions={{ originCity, destinationCity }} />;
}

function CteProcessContent({ scope, processId, context, ready, canRead, canCancel, canConfirm, suggestions }: {
  readonly scope: string;
  readonly processId: string;
  readonly context: ReturnType<typeof useFinanceApiContext>["context"];
  readonly ready: boolean;
  readonly canRead: boolean;
  readonly canCancel: boolean;
  readonly canConfirm: boolean;
  readonly suggestions: CteTransportSuggestions;
}) {
  const { data, status, refresh, stale, lastUpdatedAt } = useServerRead(scope, () => listCteForProcess(context, processId), ready && canRead);
  const transport = useServerRead(scope, () => loadCteTransportConfirmation(context, processId), ready && canConfirm);
  const [transportOpen, setTransportOpen] = useState(false);
  const allowConfirmation = canConfirm && transport.status === "ready" && !transport.stale;
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const attempts = useRef(new Map<string, { reason: string; id: string }>());
  const [notice, setNotice] = useState<string | null>(null);
  const rows = data ?? [];
  const cancelTarget = canCancel && !stale ? rows.find((row) => row.id === cancelId && row.canCancel) : undefined;
  const filtered = filter === "all" ? rows : rows.filter((row) => row.status === filter);
  const changeFilter = (next: Filter) => {
    setFilter(next);
    setExpanded(null);
  };

  return (
    <section className="ui-card cte-process-panel" aria-label="Conhecimentos de transporte">
      <header className="ui-card__header">
        <h2>Conhecimentos de transporte (CT-e)</h2>
        {allowConfirmation && <button type="button" className="ui-button ui-button--secondary"
          onClick={() => { setNotice(null); setTransportOpen(true); }}>
          {transport.data ? "Revisar trajeto" : "Confirmar trajeto"}
        </button>}
      </header>
      {!canRead && canConfirm && transport.status === "loading" && <Skeleton lines={3} />}
      {canConfirm && transport.status === "error" && (
        <div className="pat-banner pat-banner--error" role="alert">
          Não foi possível carregar o trajeto.
          <button type="button" className="pat-link" onClick={() => void transport.refresh()}>Tentar novamente</button>
        </div>
      )}
      {canConfirm && transport.stale && <StaleDataBanner lastUpdatedAt={transport.lastUpdatedAt} onRetry={() => void transport.refresh()} />}
      {canConfirm && transport.status === "forbidden" && <StatePanel tone="forbidden" title="Acesso restrito" detail="Seu perfil não pode confirmar o trajeto." />}
      {canRead && status === "loading" && <Skeleton lines={3} />}
      {canRead && status === "forbidden" && <StatePanel tone="forbidden" title="Acesso restrito" detail="Seu perfil não pode consultar os documentos deste processo." />}
      {canRead && status === "error" && (
        <div className="pat-banner pat-banner--error" role="alert">
          Não foi possível carregar os conhecimentos de transporte.
          <button type="button" className="pat-link" onClick={() => void refresh()}>Tentar novamente</button>
        </div>
      )}
      {stale && <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} />}
      {notice && <div className="pat-banner pat-banner--info" role="status">{notice}</div>}
      {canRead && status === "ready" && (rows.length === 0
        ? <StatePanel tone="empty" title="Nenhum conhecimento de transporte" detail="Os documentos deste processo aparecem aqui." />
        : <>
            <div className="pat-kpi-row pat-kpi-row--auto">
              {indicators.map(({ key, icon, hint }) => (
                <KpiStatCard key={key} label={filterLabels[key]} icon={icon} hint={hint} pressed={filter === key}
                  iconColor="var(--tela-info)" iconBg="var(--tela-info-fundo)"
                  value={key === "all" ? rows.length : rows.filter((row) => row.status === key).length}
                  onClick={() => changeFilter(filter === key ? "all" : key)} />
              ))}
            </div>
            <div className="cte-process-toolbar">
              <label htmlFor="cte-process-status">Situação</label>
              <select id="cte-process-status" className="ui-input" value={filter}
                onChange={(event) => {
                  const selected = event.target.value;
                  if (Object.hasOwn(filterLabels, selected)) changeFilter(selected as Filter);
                }}>
                {Object.entries(filterLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </div>
            <FilterChip label={filter === "all" ? null : filterLabels[filter]}
              onClear={() => changeFilter("all")} />
            {filtered.length === 0 ? <StatePanel tone="empty" title="Nenhum documento nesta situação" detail="Selecione Todos para ver os documentos." /> : (
              <DenseTable rows={filtered} columns={columns} keyForRow={(row) => row.id} sort={null} onSort={() => undefined}
                expandedKey={expanded} onRowClick={(row) => setExpanded(expanded === row.id ? null : row.id)}
                renderDetail={(row) => (
                  <div className="pat-ab-detail-content">
                    <div className="cte-process-properties">
                      <DetailProp label="Valor">{formatCteAmount(row)}</DetailProp>
                      <DetailProp label="Tomador">{row.details?.recipientName ?? "—"}</DetailProp>
                      <DetailProp label="Pátio">{row.details?.yardName ?? "—"}</DetailProp>
                      <DetailProp label="Origem">{row.details?.origin ?? "—"}</DetailProp>
                      <DetailProp label="Destino">{row.details?.destination ?? "—"}</DetailProp>
                      <div className="cte-process-access-key">
                        <DetailProp label="Chave de acesso">{row.details?.accessKey ?? "—"}</DetailProp>
                      </div>
                    </div>
                    {canCancel && row.canCancel && !stale && (
                      <div className="pat-ab-detail-actions">
                        <button type="button" className="ui-button ui-button--secondary cte-cancel-action"
                          onClick={() => { setNotice(null); setCancelId(row.id); }}>
                          Cancelar CT-e
                        </button>
                      </div>
                    )}
                  </div>
                )} />
            )}
          </>
      )}
      {allowConfirmation && transportOpen && (
        <CteTransportDialog context={context} processId={processId} current={transport.data} suggestions={suggestions}
          onClose={() => setTransportOpen(false)}
          onReload={() => { setTransportOpen(false); void transport.refresh(); }}
          onConfirmed={() => {
            setTransportOpen(false);
            setNotice("Trajeto confirmado.");
            void transport.refresh();
          }}
        />
      )}
      {cancelTarget && (
        <CteCancelDialog key={cancelTarget.id} row={cancelTarget} context={context} attempts={attempts.current} onClose={() => setCancelId(null)}
          onSettled={async (message) => {
            setNotice(message);
            await refresh();
            setCancelId(null);
          }} />
      )}
    </section>
  );
}

function CteCancelDialog({ row, context, attempts, onClose, onSettled }: {
  readonly row: CteRow;
  readonly context: ReturnType<typeof useFinanceApiContext>["context"];
  readonly attempts: Map<string, { reason: string; id: string }>;
  readonly onClose: () => void;
  readonly onSettled: (message: string) => Promise<void>;
}) {
  const [reason, setReason] = useState(() => attempts.get(row.id)?.reason ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(() => attempts.has(row.id));
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const length = Array.from(reason.trim()).length;
  const valid = length >= 15 && length <= 255;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !valid) return;
    const value = reason.trim();
    const previous = attempts.get(row.id);
    const id = previous?.reason === value ? previous.id : newClientActionId();
    attempts.set(row.id, { reason: value, id });
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const outcome = await requestCteCancellation(context, row.id, value, id);
      if (outcome === "cancelled") attempts.delete(row.id);
      if (active.current) await onSettled(outcome === "cancelled" ? "CT-e cancelado." : "Cancelamento solicitado. A confirmação ainda está pendente.");
    } catch (error) {
      const retrySameAction = cteCancellationUncertain(error);
      if (!retrySameAction) attempts.delete(row.id);
      if (active.current) {
        setUncertain(retrySameAction);
        setProblem(cteCancellationError(error));
      }
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return (
    <Modal open title={`Cancelar CT-e nº ${row.number}`} size="lg" onClose={busy ? undefined : onClose}>
      <form className="rp-janela" onSubmit={(event) => void submit(event)} onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); }
      }}>
        <div className="rp-janela__campos cte-cancel-summary">
          <DetailProp label="Número">{row.number}</DetailProp>
          <DetailProp label="Valor">{formatCteAmount(row)}</DetailProp>
          <DetailProp label="Data de emissão">{formatDateTime(row.issuedAt)}</DetailProp>
        </div>
        <label className="ui-field">
          <span>Motivo do cancelamento</span>
          <textarea className="ui-input" autoFocus required rows={3} value={reason} readOnly={uncertain} disabled={busy}
            aria-describedby="cte-cancel-reason-help" onChange={(event) => setReason(event.target.value)} />
          <span id="cte-cancel-reason-help" className="cte-cancel-help">
            <span>15 a 255 caracteres</span>
            <span>{length} / 255</span>
          </span>
        </label>
        {problem && <div className="pat-banner pat-banner--error" role="alert">{problem}</div>}
        <footer className="rp-janela__rodape">
          <button type="button" className="ui-button ui-button--secondary" disabled={busy} onClick={onClose}>Voltar</button>
          <button type="submit" className="ui-button ui-button--danger" disabled={busy || !valid}>
            {busy ? "Enviando…" : "Confirmar cancelamento"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
