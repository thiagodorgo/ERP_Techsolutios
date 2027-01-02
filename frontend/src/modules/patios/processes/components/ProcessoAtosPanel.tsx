import { Ban, Lock, LogIn, Unlock, type LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Alert, Button, Card, Modal } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { formatDate, formatDateTime, getStatusLabel } from "../processes.adapter";
import {
  holdProcess,
  ImpoundActionError,
  listProcessesFromApi,
  newImpoundActionId,
  reenterProcess,
  releaseProcessHold,
  voidProcess,
} from "../processes.service";
import type { ActiveHold, ImpoundStatus, ProcessDetail, ProcessesApiContext, ProcessListItem, ReentryReason } from "../processes.types";
import { ActionsLockedNotice } from "./ActionsLockedNotice";
// B-LEG-M01-05 (fatia 05c, D4) — "Atos do processo": os atos que a 05a e a 05b entregaram no servidor (bloquear,
// levantar o bloqueio, anular e reentrar), num painel único no espaço da transição de estado, igual nas 3 aparências.
// Cada cartão só existe com a chave e no estado certo (oculto, nunca desabilitado). `impound:hold` e `impound:void`
// nasceram bloqueadas para os administradores no servidor: são lidas LITERAIS na sessão (o `can()` devolve verdadeiro
// ao administrador de plataforma). O servidor é a autoridade: a recusa dele vira frase de negócio no próprio cartão.


const HOLDABLE_STATUSES: readonly ImpoundStatus[] = ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"];
const VOID_BLOCKED_STATUSES: readonly ImpoundStatus[] = ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"];
const REENTRY_STATUSES: readonly ImpoundStatus[] = ["RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT"];
const REENTRY_REASONS: readonly { readonly value: ReentryReason; readonly label: string }[] = [
  { value: "ERROR_CORRECTION", label: "Correção de erro" },
  { value: "CUSTODY_EXTENSION", label: "Prorrogação da custódia" },
  { value: "NEW_REMOVAL", label: "Nova remoção" },
];

type ActKind = "hold" | "release" | "void" | "reentry";
// "locked": nenhum ato em curso, mas o histórico não foi lido e nenhum pode começar.
type Busy = ActKind | "locked" | null;
// `reload: false` só na reentrada: ela leva ao dossiê do processo novo, que se lê sozinho ao trocar de endereço.
type Run = (kind: ActKind, act: () => Promise<void>, options?: { readonly reload?: boolean }) => Promise<void>;

function ActBox({ kind, icon: Icon, title, tone, children }: { readonly kind: ActKind; readonly icon: LucideIcon; readonly title: string; readonly tone: "primary" | "danger"; readonly children: ReactNode }) {
  return (
    <div className="ondas-processoatospanel-1"  data-ato={kind}>
      <div className="ondas-processoatospanel-2" >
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

function HoldCard({ status, busy, run, onHold }: { readonly status: ImpoundStatus; readonly busy: Busy; readonly run: Run; readonly onHold: (foundation: string) => Promise<void> }) {
  const [foundation, setFoundation] = useState("");
  const [confirming, setConfirming] = useState(false);
  return (
    <ActBox kind="hold" icon={Lock} title="Bloquear processo" tone="danger">
      <p className="ondas-processoatospanel-3" >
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
        onClick={() => setConfirming(true)}
      />
      {confirming ? (
        <Modal title="Bloquear o processo" open onClose={() => setConfirming(false)}>
          <p style={{ fontSize: 14, color: "var(--tela-texto)" }}>
            Confirma o bloqueio? O veículo não sai do pátio até o bloqueio ser levantado, com motivo e documento.
          </p>
          <p style={{ fontSize: 14, color: "var(--tela-texto)", overflowWrap: "anywhere" }}>Fundamento: {foundation.trim()}</p>
          <footer className="ondas-vacatespotmodal-1" >
            <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>Cancelar</Button>
            <Button
              type="button"
              variant="danger"
              disabled={busy !== null}
              onClick={() => {
                setConfirming(false);
                void run("hold", () => onHold(foundation));
              }}
            >
              Confirmar bloqueio
            </Button>
          </footer>
        </Modal>
      ) : null}
    </ActBox>
  );
}

function ReleaseHoldCard({ activeHold, busy, run, onRelease }: { readonly activeHold: ActiveHold; readonly busy: Busy; readonly run: Run; readonly onRelease: (reason: string, documentReference: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [documentReference, setDocumentReference] = useState("");
  return (
    <ActBox kind="release" icon={Unlock} title="Levantar bloqueio" tone="primary">
      <p className="ondas-processoatospanel-3" >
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

// B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — só o que ainda está chegando pode ser repetido de outro.
const REPEATED_STATUSES: readonly ImpoundStatus[] = ["IN_REMOVAL", "RECEPTION"];
type RepeatedOptions = { readonly state: "loading" | "ready" | "failed"; readonly items: readonly ProcessListItem[] };

/** Os abertos da mesma placa (ou chassi) no mesmo pátio, pela lista de processos. Quem decide se é a mesma entrada é o servidor. */
function useRepeatedOptions(process: ProcessDetail, context: ProcessesApiContext, wanted: boolean): RepeatedOptions {
  const [options, setOptions] = useState<RepeatedOptions>({ state: "loading", items: [] });
  const { id, yardId, vehiclePlate, vehicleChassis } = process;
  useEffect(() => {
    if (!wanted || !yardId) return;
    const plate = vehiclePlate ?? "";
    const search = plate ? undefined : (vehicleChassis ?? undefined);
    if (!plate && !search) return setOptions({ state: "ready", items: [] });
    let active = true;
    setOptions({ state: "loading", items: [] });
    void listProcessesFromApi(context, { yardId, plate, search, limit: 100 }).then((data) => {
      if (!active) return;
      const items = data.items.filter((item) => item.id !== id && !VOID_BLOCKED_STATUSES.includes(item.status)
        && (plate ? item.vehiclePlate === plate : item.vehicleChassis === vehicleChassis));
      setOptions({ state: data.source === "fallback" ? "failed" : "ready", items });
    });
    return () => { active = false; };
  }, [context, id, yardId, vehiclePlate, vehicleChassis, wanted]);
  return options;
}

function VoidCard({ process, context, canMarkRepeated, busy, run, onVoid }: {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  readonly canMarkRepeated: boolean;
  readonly busy: Busy;
  readonly run: Run;
  readonly onVoid: (reason: string, clientActionId: string, duplicateOfProcessId?: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [repeated, setRepeated] = useState(false);
  const [originalId, setOriginalId] = useState("");
  const marked = canMarkRepeated && repeated;
  const options = useRepeatedOptions(process, context, marked);
  // Um id por cartão montado: todo reenvio do mesmo cartão repete o id (o servidor devolve o ato já gravado).
  const [clientActionId, setClientActionId] = useState(newImpoundActionId);
  const choose = (next: { readonly repeated: boolean; readonly originalId: string }) => {
    setRepeated(next.repeated);
    setOriginalId(next.originalId);
    setClientActionId(newImpoundActionId()); // outro pedido, outra chave
  };
  return (
    <ActBox kind="void" icon={Ban} title="Anular processo" tone="danger">
      <p className="ondas-processoatospanel-3" >O registro e a trilha continuam consultáveis; o processo sai das filas.</p>
      <label className="ui-field" htmlFor="ato-anular-motivo">
        <span>Motivo da anulação *</span>
        <textarea id="ato-anular-motivo" className="ui-input" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={2000} required aria-required="true" placeholder="Por que o processo está sendo anulado." />
      </label>
      {canMarkRepeated ? (
        <label className="ondas-processoatospanel-4"  htmlFor="ato-anular-repetido">
          <input id="ato-anular-repetido" type="checkbox" checked={repeated} onChange={(event) => choose({ repeated: event.target.checked, originalId: "" })} />
          <span>É repetido de outro processo</span>
        </label>
      ) : null}
      {marked && options.state === "loading" ? <p role="status" className="ondas-processoatospanel-3" >Procurando os processos abertos deste veículo no pátio…</p> : null}
      {marked && options.state === "failed" ? <Alert title="Não foi possível listar os processos" tone="warning">Desmarque e marque de novo para tentar outra vez.</Alert> : null}
      {marked && options.state === "ready" && options.items.length === 0 ? (
        <p role="status" className="ondas-processoatospanel-3" >Não há outro processo aberto deste veículo neste pátio.</p>
      ) : null}
      {marked && options.items.length > 0 ? (
        <>
          <label className="ui-field" htmlFor="ato-anular-original">
            <span>Processo que fica *</span>
            <select id="ato-anular-original" className="ui-input" value={originalId} onChange={(event) => choose({ repeated: true, originalId: event.target.value })} required aria-required="true">
              <option value="">Selecione o processo</option>
              {options.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {`${item.vehiclePlate ?? item.vehicleChassis ?? "Sem placa"} · ${item.statusLabel} · aberto em ${formatDateTime(item.createdAt)}`}
                </option>
              ))}
            </select>
          </label>
          <p className="ondas-processoatospanel-3" >As cobranças em aberto deste processo são zeradas com um ajuste, sem apagar nada. A vaga passa para o processo que fica, se ele ainda não tiver uma.</p>
        </>
      ) : null}
      <SubmitRow
        label="Anular processo"
        busyLabel="Registrando…"
        tone="danger"
        busy={busy === "void"}
        disabled={busy !== null || !reason.trim() || (marked && !originalId)}
        onClick={() => void run("void", () => onVoid(reason, clientActionId, marked ? originalId : undefined))}
      />
    </ActBox>
  );
}

function ReentryCard({ busy, run, onReenter }: { readonly busy: Busy; readonly run: Run; readonly onReenter: (reason: ReentryReason, clientActionId: string) => Promise<void> }) {
  const [reason, setReason] = useState<ReentryReason | "">("");
  const [clientActionId] = useState(newImpoundActionId);
  return (
    <ActBox kind="reentry" icon={LogIn} title="Reentrar no pátio" tone="primary">
      <p className="ondas-processoatospanel-3" >Abre um processo novo, ligado a este; a entrada fica no dia seguinte à saída.</p>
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
  hasCharge = false,
  returnProcessId = null,
  eventsUnread = false,
  onRetry,
  context,
  onDone,
}: {
  readonly process: ProcessDetail;
  readonly activeHold: ActiveHold | null;
  /** Há cobrança lançada, pela conta que a ficha já lê. Zerá-la exige também a permissão de lançar ajuste. */
  readonly hasCharge?: boolean;
  /** O processo em que este veículo voltou. Com ele, o servidor recusa outra reentrada: o cartão leva ao retorno. */
  readonly returnProcessId?: string | null;
  /** O histórico não foi lido: bloqueio e retorno são os da última leitura. O cartão fica, com o envio travado. */
  readonly eventsUnread?: boolean;
  readonly onRetry?: () => void;
  readonly context: ProcessesApiContext;
  readonly onDone: () => void;
}) {
  const { can, permissions } = usePermissions();
  const navigate = useNavigate();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [running, setBusy] = useState<ActKind | null>(null);
  const busy = running ?? (eventsUnread ? "locked" : null);
  const [errors, setErrors] = useState<Partial<Record<ActKind, string>>>({});

  const canHold = permissions.includes("impound:hold");
  const canVoid = permissions.includes("impound:void");
  const canZeroCharges = permissions.includes("charging:create") && permissions.includes("screen:impound_charges");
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
          {eventsUnread ? <ActionsLockedNotice onRetry={onRetry} /> : null}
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
              <VoidCard
                process={process}
                context={context}
                canMarkRepeated={REPEATED_STATUSES.includes(status) && (!hasCharge || canZeroCharges)}
                busy={busy}
                run={run}
                onVoid={(reason, clientActionId, duplicateOfProcessId) => voidProcess(context, process.id, { reason, clientActionId, duplicateOfProcessId })}
              />
            </>
          ) : null}
          {showReentry && returnProcessId ? (
            <ActBox kind="reentry" icon={LogIn} title="Veículo de volta ao pátio" tone="primary">
              <p className="ondas-processoatospanel-3" >
                Este veículo já voltou depois desta saída.{" "}
                <Link to={`/patios/processos/${encodeURIComponent(returnProcessId)}`} style={{ color: "var(--color-status-info)", textDecoration: "underline" }} data-acao="abrir-processo-de-retorno">
                  Abrir o processo de retorno
                </Link>
              </p>
            </ActBox>
          ) : null}
          {showReentry && !returnProcessId ? (
            <>
              <ActError message={errors.reentry ?? null} />
              <ReentryCard
                busy={busy}
                run={run}
                onReenter={async (reason, clientActionId) => {
                  const { newProcessId } = await reenterProcess(context, process.id, { reason, clientActionId });
                  if (mounted.current) navigate(`/patios/processos/${encodeURIComponent(newProcessId)}`);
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
