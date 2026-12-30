import { useEffect, useRef, useState, type FormEvent } from "react";

import { DenseTable } from "../../../../components/dense-list";
import { DetailProp, KpiStatCard, StaleDataBanner, StatusPill, FilterChip } from "../../../../components/patterns";
import { EmptyState, Modal, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useFinanceApiContext } from "../../accounts/useFinancialAccounts";
import { useServerRead } from "../../useServerRead";
import { cteCancellationError, cteCancellationUncertain, listCteForProcess, requestCteCancellation, type CteRow } from "../cte-process.service";
import { FISCAL_READ_PERMISSION, FISCAL_SITUATION, formatDateTime, newClientActionId } from "../fiscal-documents.labels";

const filterOptions = [
  { key: "all", label: "Todos" },
  { key: "CONFIRMED", label: "Emitidos" },
  { key: "CANCELLED", label: "Cancelados" },
] as const;

type Filter = (typeof filterOptions)[number]["key"];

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

export function CteProcessPanel({ processId, yardId }: { readonly processId: string; readonly yardId: string | null }) {
  const { context, ready } = useFinanceApiContext();
  const { session } = useAuth();
  const { can } = usePermissions();
  if (!can(FISCAL_READ_PERMISSION)) return null;
  const scope = JSON.stringify([session?.user.id, context.tenantId, context.branchId, context.role, context.permissions, processId, yardId]);
  return <CteProcessContent key={scope} scope={scope} processId={processId} context={context} ready={ready}
    canCancel={can("fiscal_documents:cancel")} />;
}

function CteProcessContent({ scope, processId, context, ready, canCancel }: {
  readonly scope: string;
  readonly processId: string;
  readonly context: ReturnType<typeof useFinanceApiContext>["context"];
  readonly ready: boolean;
  readonly canCancel: boolean;
}) {
  const { data, status, refresh, stale, lastUpdatedAt } = useServerRead(scope, () => listCteForProcess(context, processId), ready);
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const attempts = useRef(new Map<string, { reason: string; id: string }>());
  const [notice, setNotice] = useState<string | null>(null);
  const rows = data ?? [];
  const cancelTarget = canCancel && !stale ? rows.find((row) => row.id === cancelId && row.canCancel) : undefined;
  const filtered = filter === "all" ? rows : rows.filter((row) => row.status === filter);

  return (
    <section className="ui-card" aria-label="Conhecimentos de transporte">
      <header className="ui-card__header"><h2>Conhecimentos de transporte (CT-e)</h2></header>
      {status === "loading" && <Skeleton lines={3} />}
      {status === "forbidden" && <EmptyState title="Acesso restrito" detail="Seu perfil não pode consultar os documentos deste processo." />}
      {status === "error" && (
        <div className="pat-banner pat-banner--error" role="alert">
          Não foi possível carregar os conhecimentos de transporte.
          <button type="button" className="pat-link" onClick={() => void refresh()}>Tentar novamente</button>
        </div>
      )}
      {stale && <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} />}
      {notice && <div className="pat-banner pat-banner--info" role="status">{notice}</div>}
      {status === "ready" && (rows.length === 0
        ? <EmptyState title="Nenhum conhecimento de transporte" detail="Os documentos deste processo aparecem aqui." />
        : <>
            <div className="pat-kpi-row pat-kpi-row--3">
              {filterOptions.map(({ key, label }) => (
                <KpiStatCard key={key} label={label} pressed={filter === key}
                  value={key === "all" ? rows.length : rows.filter((row) => row.status === key).length}
                  onClick={() => { setFilter(key); setExpanded(null); }} />
              ))}
            </div>
            <FilterChip label={filter === "all" ? null : filterOptions.find(({ key }) => key === filter)?.label ?? null}
              onClear={() => { setFilter("all"); setExpanded(null); }} />
            {filtered.length === 0 ? <EmptyState title="Nenhum documento nesta situação" detail="Selecione Todos para ver os documentos." /> : (
              <DenseTable rows={filtered} columns={columns} keyForRow={(row) => row.id} sort={null} onSort={() => undefined}
                expandedKey={expanded} onRowClick={(row) => setExpanded(expanded === row.id ? null : row.id)}
                renderDetail={(row) => (
                  <div className="pat-ab-detail-content">
                    <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                      <DetailProp label="Número">{row.number}</DetailProp>
                      <DetailProp label="Data de emissão">{formatDateTime(row.issuedAt)}</DetailProp>
                    </div>
                    {canCancel && row.canCancel && !stale && (
                      <button type="button" className="ui-button ui-button--danger" onClick={() => { setNotice(null); setCancelId(row.id); }}>
                        Cancelar CT-e
                      </button>
                    )}
                  </div>
                )} />
            )}
          </>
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
        <label className="ui-field">
          <span>Motivo do cancelamento</span>
          <textarea className="ui-input" autoFocus required rows={3} value={reason} readOnly={uncertain} disabled={busy}
            aria-describedby="cte-cancel-reason-help" onChange={(event) => setReason(event.target.value)} />
        </label>
        <p id="cte-cancel-reason-help">Informe de 15 a 255 caracteres.</p>
        {problem && <div className="pat-banner pat-banner--error" role="alert">{problem}</div>}
        <footer className="pat-ab-detail-actions">
          <button type="button" className="ui-button ui-button--secondary" disabled={busy} onClick={onClose}>Voltar</button>
          <button type="submit" className="ui-button ui-button--danger" disabled={busy || !valid}>
            {busy ? "Enviando…" : "Confirmar cancelamento"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
