import { Ban, Lock, LogIn, Unlock, type LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { Alert, Button, Card } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { formatDate, getStatusLabel } from "../processes.adapter";
import {
  holdProcess,
  ImpoundActionError,
  newImpoundActionId,
  reenterProcess,
  releaseProcessHold,
  voidProcess,
} from "../processes.service";
import type { ActiveHold, ImpoundStatus, ProcessDetail, ProcessesApiContext, ReentryReason } from "../processes.types";

// B-LEG-M01-05 (fatia 05c, D4) — "Atos do processo": os atos que a 05a e a 05b entregaram no servidor (bloquear,
// levantar o bloqueio, anular e reentrar), num painel único no espaço da transição de estado, igual nas 3 aparências.
// Cada cartão só existe com a chave e no estado certo (oculto, nunca desabilitado). `impound:hold` e `impound:void`
// nasceram bloqueadas para os administradores no servidor: são lidas LITERAIS na sessão (o `can()` devolve verdadeiro
// ao administrador de plataforma). O servidor é a autoridade: a recusa dele vira frase de negócio no próprio cartão.
const actBox: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: 10, padding: 14, display: "flex", flexDirection: "column", gap: 8 };
const headRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const descStyle: CSSProperties = { fontSize: 13, color: "var(--text-secondary)", margin: 0 };

const HOLDABLE_STATUSES: readonly ImpoundStatus[] = ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"];
const VOID_BLOCKED_STATUSES: readonly ImpoundStatus[] = ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"];
const REENTRY_STATUSES: readonly ImpoundStatus[] = ["RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT"];
const REENTRY_REASONS: readonly { readonly value: ReentryReason; readonly label: string }[] = [
  { value: "ERROR_CORRECTION", label: "Correção de erro" },
  { value: "CUSTODY_EXTENSION", label: "Prorrogação da custódia" },
  { value: "NEW_REMOVAL", label: "Nova remoção" },
];

type ActKind = "hold" | "release" | "void" | "reentry";
// `reload: false` só na reentrada: ela leva ao dossiê do processo novo, que se lê sozinho ao trocar de endereço.
type Run = (kind: ActKind, act: () => Promise<void>, options?: { readonly reload?: boolean }) => Promise<void>;

function ActBox({ kind, icon: Icon, title, tone, children }: { readonly kind: ActKind; readonly icon: LucideIcon; readonly title: string; readonly tone: "primary" | "danger"; readonly children: ReactNode }) {
  return (
    <div style={actBox} data-ato={kind}>
      <div style={headRow}>
        <Icon size={16} aria-hidden color={tone === "danger" ? "var(--color-status-danger)" : "var(--color-status-info)"} />
        <strong style={{ fontSize: 14, color: "var(--text-primary)" }}>{title}</strong>
      </div>
      {children}
    </div>
  );
}

function ActError({ message }: { readonly message: string | null }) {
  return message ? (
    <Alert title="Não foi possível concluir" tone="danger">
      {message}
    </Alert>
  ) : null;
}

function SubmitRow({ label, busyLabel, busy, disabled, tone, onClick }: { readonly label: string; readonly busyLabel: string; readonly busy: boolean; readonly disabled: boolean; readonly tone: "primary" | "danger"; readonly onClick: () => void }) {
  return (
    <div style={{ display: "flex", justifyContent: "flex-end" }}>
      <Button type="button" variant={tone} onClick={onClick} disabled={disabled} aria-label={label}>
        {busy ? busyLabel : label}
      </Button>
    </div>
  );
}

function HoldCard({ status, busy, run, onHold }: { readonly status: ImpoundStatus; readonly busy: ActKind | null; readonly run: Run; readonly onHold: (foundation: string) => Promise<void> }) {
  const [foundation, setFoundation] = useState("");
  return (
    <ActBox kind="hold" icon={Lock} title="Bloquear processo" tone="danger">
      <p style={descStyle}>
        {status === "AUCTION_CLOSED"
          ? "A venda fica como está; a retirada fica bloqueada até o levantamento."
          : "O processo fica bloqueado e volta a esta etapa quando o bloqueio for levantado."}
      </p>
      <label className="ui-field" htmlFor="ato-bloqueio-fundamento">
        <span>Fundamento do bloqueio *</span>
        <textarea id="ato-bloqueio-fundamento" className="ui-input" value={foundation} onChange={(event) => setFoundation(event.target.value)} rows={3} maxLength={2000} required aria-required="true" placeholder="Ex.: nº e vara da ordem judicial." />
      </label>
      <SubmitRow
        label="Bloquear processo"
        busyLabel="Registrando…"
        tone="danger"
        busy={busy === "hold"}
        disabled={busy !== null || !foundation.trim()}
        onClick={() => void run("hold", () => onHold(foundation))}
      />
    </ActBox>
  );
}

function ReleaseHoldCard({ activeHold, busy, run, onRelease }: { readonly activeHold: ActiveHold; readonly busy: ActKind | null; readonly run: Run; readonly onRelease: (reason: string, documentReference: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [documentReference, setDocumentReference] = useState("");
  return (
    <ActBox kind="release" icon={Unlock} title="Levantar bloqueio" tone="primary">
      <p style={descStyle}>
        Bloqueado desde {formatDate(activeHold.since)}; volta para {getStatusLabel(activeHold.originStatus)}.
      </p>
      <label className="ui-field" htmlFor="ato-levantar-motivo">
        <span>Motivo do levantamento *</span>
        <textarea id="ato-levantar-motivo" className="ui-input" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={2000} required aria-required="true" placeholder="Por que o bloqueio está sendo levantado." />
      </label>
      <label className="ui-field" htmlFor="ato-levantar-documento">
        <span>Documento que levanta o bloqueio *</span>
        <input id="ato-levantar-documento" className="ui-input" value={documentReference} onChange={(event) => setDocumentReference(event.target.value)} maxLength={280} required aria-required="true" placeholder="Ex.: Ofício nº 1234/2026 — 3ª Vara" />
      </label>
      <SubmitRow
        label="Levantar bloqueio"
        busyLabel="Registrando…"
        tone="primary"
        busy={busy === "release"}
        disabled={busy !== null || !reason.trim() || !documentReference.trim()}
        onClick={() => void run("release", () => onRelease(reason, documentReference))}
      />
    </ActBox>
  );
}

function VoidCard({ busy, run, onVoid }: { readonly busy: ActKind | null; readonly run: Run; readonly onVoid: (reason: string, clientActionId: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  // Um id por cartão montado: todo reenvio do mesmo cartão repete o id (o servidor devolve o ato já gravado).
  const [clientActionId] = useState(newImpoundActionId);
  return (
    <ActBox kind="void" icon={Ban} title="Anular processo" tone="danger">
      <p style={descStyle}>O registro e a trilha continuam consultáveis; o processo sai das filas.</p>
      <label className="ui-field" htmlFor="ato-anular-motivo">
        <span>Motivo da anulação *</span>
        <textarea id="ato-anular-motivo" className="ui-input" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={2000} required aria-required="true" placeholder="Por que o processo está sendo anulado." />
      </label>
      <SubmitRow
        label="Anular processo"
        busyLabel="Registrando…"
        tone="danger"
        busy={busy === "void"}
        disabled={busy !== null || !reason.trim()}
        onClick={() => void run("void", () => onVoid(reason, clientActionId))}
      />
    </ActBox>
  );
}

function ReentryCard({ busy, run, onReenter }: { readonly busy: ActKind | null; readonly run: Run; readonly onReenter: (reason: ReentryReason, clientActionId: string) => Promise<void> }) {
  const [reason, setReason] = useState<ReentryReason | "">("");
  const [clientActionId] = useState(newImpoundActionId);
  return (
    <ActBox kind="reentry" icon={LogIn} title="Reentrar no pátio" tone="primary">
      <p style={descStyle}>Abre um processo novo, ligado a este; a entrada fica no dia seguinte à saída.</p>
      <label className="ui-field" htmlFor="ato-reentrada-motivo">
        <span>Motivo *</span>
        <select id="ato-reentrada-motivo" className="ui-input" value={reason} onChange={(event) => setReason(event.target.value as ReentryReason | "")} required aria-required="true">
          <option value="">Selecione o motivo</option>
          {REENTRY_REASONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <SubmitRow
        label="Reentrar no pátio"
        busyLabel="Registrando…"
        tone="primary"
        busy={busy === "reentry"}
        disabled={busy !== null || !reason}
        onClick={() => {
          if (reason) void run("reentry", () => onReenter(reason, clientActionId), { reload: false });
        }}
      />
    </ActBox>
  );
}

export function ProcessoAtosPanel({
  process,
  activeHold,
  context,
  onDone,
}: {
  readonly process: ProcessDetail;
  readonly activeHold: ActiveHold | null;
  readonly context: ProcessesApiContext;
  readonly onDone: () => void;
}) {
  const { can, permissions } = usePermissions();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<ActKind | null>(null);
  const [errors, setErrors] = useState<Partial<Record<ActKind, string>>>({});

  const canHold = permissions.includes("impound:hold");
  const canVoid = permissions.includes("impound:void");
  const canReenter = can("impound:create") && can("impound:transition");

  const status = process.status;
  const showHold = canHold && activeHold === null && HOLDABLE_STATUSES.includes(status);
  const showRelease = canHold && activeHold !== null;
  const showVoid = canVoid && activeHold === null && !VOID_BLOCKED_STATUSES.includes(status);
  const showReentry = canReenter && REENTRY_STATUSES.includes(status);

  // Guarda de reentrância (como a do TransicaoFsmPanel): um ato por vez; a recusa fica no próprio cartão.
  const run: Run = async (kind, act, options) => {
    if (busy !== null) return;
    setBusy(kind);
    setErrors((current) => ({ ...current, [kind]: undefined }));
    try {
      await act();
      if (options?.reload !== false) onDone();
    } catch (error) {
      const message = error instanceof ImpoundActionError ? error.message : "Não foi possível concluir o ato.";
      setErrors((current) => ({ ...current, [kind]: message }));
    } finally {
      setBusy(null);
    }
  };

  if (!showHold && !showRelease && !showVoid && !showReentry) return null;

  return (
    <div data-painel="atos-do-processo">
      <Card title="Atos do processo">
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {showHold ? (
            <>
              <ActError message={errors.hold ?? null} />
              <HoldCard status={status} busy={busy} run={run} onHold={(foundation) => holdProcess(context, process.id, { foundation })} />
            </>
          ) : null}
          {showRelease && activeHold ? (
            <>
              <ActError message={errors.release ?? null} />
              <ReleaseHoldCard activeHold={activeHold} busy={busy} run={run} onRelease={(reason, documentReference) => releaseProcessHold(context, process.id, { reason, documentReference })} />
            </>
          ) : null}
          {showVoid ? (
            <>
              <ActError message={errors.void ?? null} />
              <VoidCard busy={busy} run={run} onVoid={(reason, clientActionId) => voidProcess(context, process.id, { reason, clientActionId })} />
            </>
          ) : null}
          {showReentry ? (
            <>
              <ActError message={errors.reentry ?? null} />
              <ReentryCard
                busy={busy}
                run={run}
                onReenter={async (reason, clientActionId) => {
                  const { newProcessId } = await reenterProcess(context, process.id, { reason, clientActionId });
                  navigate(`/patios/processos/${encodeURIComponent(newProcessId)}`);
                }}
              />
            </>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

export default ProcessoAtosPanel;
