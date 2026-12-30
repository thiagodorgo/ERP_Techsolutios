import { Ban, CalendarClock, Check, CheckCircle2, Printer } from "lucide-react";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { NotificationActions } from "../../notifications/components/NotificationActions";
import { dueAtFromBusinessDay, formatInstantDate, isUnanswered, presentationErrorText, presentationVehicleLabel } from "../presentations.adapter";
import { PresentationProofField } from "./PresentationProofField";
import { completePresentation, correctPresentation, fetchPresentationDetail, fetchPresentationHistory, voidPresentation } from "../presentations.service";
import { RepairTermPrint } from "./RepairTermPrint";
import type { PresentationItem, PresentationsApiContext } from "../presentations.types";

// B-RAP-REPARO-REAPRESENTACAO (F2) — as ações do detalhe de "Veículos a apresentar": marcar como apresentado,
// corrigir o prazo, anular, imprimir o termo e notificar a reapresentação vencida. O gate é a inclusão estrita da permissão da sessão (o mesmo
// predicado do servidor); sem a chave, a ação não existe no DOM. O "apresentado" encerra a obrigação e pede confirmação.
// A correção leva a versão lida quando o formulário abriu: a página se atualiza sozinha, e reler a versão no envio
// sobrescreveria em silêncio a correção de outra pessoa.

type Mode = "complete" | "correct" | "void" | "term" | null;

const REASON_MIN = 5;
const REASON_MAX = 500;

// O servidor não tem chave de repetição nestas rotas: quem impede o ato dobrado é o estado. Se o reenvio é recusado
// como já feito, o histórico diz se foi este mesmo pedido (mesmo comprovante, ou mesmo prazo e motivo).
type Evidence = Parameters<typeof completePresentation>[3];

async function sendAct(
  send: typeof completePresentation, kind: "PRESENTED" | "VOIDED", context: PresentationsApiContext, item: PresentationItem, evidence: Evidence,
): Promise<void> {
  try {
    await send(context, item.processId, item.id, evidence);
  } catch (error) {
    if (!(error instanceof ApiError && error.reason === "presentation_closed")) throw error;
    const events = await fetchPresentationHistory(context, item.processId, item.id).catch(() => []);
    if (!events.some((event) => event.kind === kind && event.proofId === evidence.proofId)) throw error;
  }
}

// A hora do ato é a do primeiro envio: o reenvio de um pedido sem resposta leva o mesmo corpo.
function useActInstant() {
  const instant = useRef<string | null>(null);
  return {
    read: () => (instant.current ??= new Date().toISOString()),
    release: (error: unknown) => {
      if (!isUnanswered(error)) instant.current = null;
    },
  };
}

function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}

// Enquanto um formulário grava, os botões de cima ficam travados (não se troca de ação no meio do envio).
function useReportBusy(busy: boolean, onBusy: (busy: boolean) => void) {
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);
}

function ErrorNotice({ message }: { readonly message: string | null }) {
  return message ? (
    <div role="alert">
      <Alert title="Não registrado" tone="danger">
        {message}
      </Alert>
    </div>
  ) : null;
}

function useClosureVersion(item: PresentationItem, context: PresentationsApiContext) {
  const [version, setVersion] = useState(item.version);
  const [latest, setLatest] = useState<Awaited<ReturnType<typeof fetchPresentationDetail>> | null>(null);
  const [checking, setChecking] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const mounted = useMounted();

  async function refresh() {
    setVersion(null);
    setChecking(true);
    setReadFailed(false);
    try {
      const detail = await fetchPresentationDetail(context, item.processId, item.id);
      if (!mounted.current) return;
      setLatest(detail);
      setVersion(isOpenPresentation(detail) ? detail.version : null);
    } catch {
      if (mounted.current) setReadFailed(true);
    } finally {
      if (mounted.current) setChecking(false);
    }
  }

  return { version, latest, checking, readFailed, refresh };
}

function isOpenPresentation(item: PresentationItem): boolean {
  return item.state === "OPEN" || item.state === "OVERDUE" || item.state === "NOTIFIED";
}

function ClosureVersionNotice({ latest, checking, readFailed, refresh }: ReturnType<typeof useClosureVersion>) {
  if (checking) return <p role="status">Consultando a versão atual…</p>;
  if (readFailed) return <button type="button" className="pat-btn" onClick={() => void refresh()}>Consultar a versão atual</button>;
  if (!latest) return null;
  return (
    <p role="status">
      Versão {latest.version} · Prazo atual: {formatInstantDate(latest.dueAt)}.
      {" "}{isOpenPresentation(latest) ? "Confira os dados antes de confirmar de novo." : "A obrigação já foi encerrada."}
    </p>
  );
}

function CompleteConfirm({ item, context, onCancel, onDone, onBusy }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onCancel: () => void; readonly onDone: () => void; readonly onBusy: (busy: boolean) => void }) {
  const mounted = useMounted();
  const closure = useClosureVersion(item, context);
  const [busy, setBusy] = useState(false);
  useReportBusy(busy, onBusy);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [proofId, setProofId] = useState<string>();
  const canSubmit = Boolean(context.token && reason.trim() && proofId && closure.version !== null && !busy && !closure.checking);
  const instant = useActInstant();
  const confirm = async () => {
    if (!canSubmit || !proofId || closure.version === null) return;
    setBusy(true);
    setError(null);
    try {
      await sendAct(completePresentation, "PRESENTED", context, item, { occurredAt: instant.read(), reason: reason.trim(), proofId, expectedVersion: closure.version });
      if (mounted.current) onDone();
    } catch (caught) {
      instant.release(caught);
      if (mounted.current) {
        const stale = caught instanceof ApiError && caught.reason === "presentation_version_conflict";
        setError(stale ? "A obrigação foi atualizada. Seu motivo e comprovante continuam aqui." : presentationErrorText(caught));
        if (stale) await closure.refresh();
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <Modal title="Marcar como apresentado" open onClose={busy ? undefined : onCancel} size="lg">
      <div className="pat-ab-detail-content" onKeyDown={(event) => { if (event.key === "Escape" && !busy) onCancel(); }}>
        <div className="nt-form">
          <p className="pat-ab-detail-note">Confirmar que o veículo foi apresentado? A obrigação fica encerrada e não volta.</p>
          <label className="ui-field">
            <span>Motivo</span>
            <textarea className="ui-input" rows={2} maxLength={REASON_MAX} value={reason} onChange={event => setReason(event.target.value)} required autoFocus />
          </label>
          <PresentationProofField context={context} entityType="impound_presentation" entityId={item.id}
            disabled={busy || !context.token} onProof={setProofId} />
        </div>
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn" disabled={busy} onClick={onCancel}>Cancelar</button>
          <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void confirm()}>
            <Check size={14} aria-hidden="true" />
            Confirmar
          </button>
        </div>
        <ErrorNotice message={error} />
        <ClosureVersionNotice {...closure} />
      </div>
    </Modal>
  );
}

function CorrectionForm({ item, context, onCancel, onDone, onBusy }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onCancel: () => void; readonly onDone: () => void; readonly onBusy: (busy: boolean) => void }) {
  const mounted = useMounted();
  const { id, processId } = item;
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof fetchPresentationDetail>> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [readError, setReadError] = useState<string | null>(null);
  useEffect(() => {
    if (detail) return;
    const controller = new AbortController();
    void fetchPresentationDetail(context, processId, id, controller.signal).then((current) => {
      if (!controller.signal.aborted) setDetail(current);
    }, (caught: unknown) => {
      if (!controller.signal.aborted) setReadError(presentationErrorText(caught));
    });
    return () => controller.abort();
  }, [context, processId, id, attempt, detail]);
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useReportBusy(busy, onBusy);
  const [error, setError] = useState<string | null>(null);
  const dueAt = dueAtFromBusinessDay(day);
  const trimmed = reason.trim();
  const closed = detail?.state === "PRESENTED" || detail?.state === "VOIDED";
  const canSubmit = !busy && dueAt !== null && detail !== null && !closed && trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;

  const finishSaved = async () => {
    // A gravação confirmada deve fechar o formulário mesmo se a releitura falhar.
    await fetchPresentationDetail(context, processId, id).catch(() => undefined);
    if (mounted.current) onDone();
  };

  const submit = async () => {
    if (!canSubmit || dueAt === null || !detail) return;
    const expectedVersion = detail.version;
    setBusy(true);
    setError(null);
    try {
      await correctPresentation(context, item.processId, item.id, { dueAt, reason: trimmed, expectedVersion });
      await finishSaved();
    } catch (caught) {
      // Reenvio depois de resposta perdida: a versão já andou. Se a correção gravada é esta, está feito.
      const done = caught instanceof ApiError && caught.reason === "presentation_version_conflict"
        && (await fetchPresentationHistory(context, item.processId, item.id).catch(() => []))
          .some((event) => event.kind === "CORRECTED" && event.version === expectedVersion + 1 && event.dueAt === dueAt && event.reason === trimmed);
      if (!mounted.current) return;
      if (done) await finishSaved();
      else setError(presentationErrorText(caught));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <Modal title="Corrigir prazo" open onClose={busy ? undefined : onCancel} size="lg">
      <div className="pat-ab-detail-content" onKeyDown={(event) => { if (event.key === "Escape" && !busy) onCancel(); }}>
        {!detail && !readError ? <p role="status">Carregando o prazo atual…</p> : null}
        {readError ? <div role="alert">{readError} <Button type="button" onClick={() => { setReadError(null); setAttempt((current) => current + 1); }}>Tentar novamente</Button></div> : null}
        {closed ? <p role="alert">Esta apresentação já foi encerrada.</p> : null}
        <div className="nt-form" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1fr)" }}>
          <Input label="Novo prazo" type="date" value={day} onChange={(event) => setDay(event.target.value)} required autoFocus />
          <label className="ui-field">
            <span>Motivo</span>
            <textarea className="ui-input" rows={2} maxLength={REASON_MAX} placeholder="ex.: termo retificado" value={reason} onChange={(event) => setReason(event.target.value)} required />
            <small style={{ fontWeight: "normal" }}>{`${trimmed.length}/${REASON_MAX} caracteres · mínimo ${REASON_MIN}`}</small>
          </label>
          <div className="ui-field">
            <span>Prazo atual</span>
            <strong>{detail ? formatInstantDate(detail.dueAt) : "—"}</strong>
            <small style={{ fontWeight: "normal" }}>O novo prazo vale até o fim do dia escolhido.</small>
          </div>
        </div>
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn" disabled={busy} onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void submit()}>
            <Check size={14} aria-hidden="true" />
            Salvar o novo prazo
          </button>
        </div>
        <ErrorNotice message={error} />
      </div>
    </Modal>
  );
}

// Anular: o servidor exige motivo e comprovante armazenado. Janela no molde de "Revogar a saída".
function VoidDialog({ item, context, onCancel, onDone, onBusy }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onCancel: () => void; readonly onDone: () => void; readonly onBusy: (busy: boolean) => void }) {
  const mounted = useMounted();
  const closure = useClosureVersion(item, context);
  const instant = useActInstant();
  const [busy, setBusy] = useState(false);
  useReportBusy(busy, onBusy);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [proofId, setProofId] = useState<string>();
  const canSubmit = Boolean(context.token && reason.trim() && proofId && closure.version !== null && !busy && !closure.checking);
  const close = () => (busy ? undefined : onCancel());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || !proofId || closure.version === null) return;
    setBusy(true);
    setError(null);
    try {
      await sendAct(voidPresentation, "VOIDED", context, item, { occurredAt: instant.read(), reason: reason.trim(), proofId, expectedVersion: closure.version });
      if (mounted.current) onDone();
    } catch (caught) {
      instant.release(caught);
      if (mounted.current) {
        const stale = caught instanceof ApiError && caught.reason === "presentation_version_conflict";
        setError(stale ? "A obrigação foi atualizada. Seu motivo e comprovante continuam aqui." : presentationErrorText(caught));
        if (stale) await closure.refresh();
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <Modal title="Anular reapresentação" open onClose={close} size="lg">
      <form noValidate data-anular-reapresentacao="" className="pat-ab-detail-content" onSubmit={(event) => void submit(event)} onKeyDown={(event) => (event.key === "Escape" ? close() : undefined)}>
        <div className="nt-form">
          <p className="pat-ab-detail-note">{`A obrigação de ${item.vehicle.plate ?? "sem placa"} (${presentationVehicleLabel(item.vehicle)}) deixa de valer e não volta. O motivo e o comprovante ficam no histórico.`}</p>
          <label className="ui-field">
            <span>Por que a reapresentação está sendo anulada? *</span>
            <textarea className="ui-input" rows={2} maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} required autoFocus />
          </label>
          <PresentationProofField context={context} entityType="impound_presentation" entityId={item.id} disabled={busy || !context.token} onProof={setProofId} />
        </div>
        <ErrorNotice message={error} />
        <ClosureVersionNotice {...closure} />
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <Button type="button" variant="ghost" onClick={close} disabled={busy} style={{ minHeight: 44 }}>Voltar</Button>
          <Button type="submit" variant="danger" disabled={!canSubmit} style={{ minHeight: 44 }}>{busy ? "Anulando…" : "Confirmar e anular"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function PresentationActions({ item, context, onDone }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onDone: () => void }) {
  const permissions = context.permissions ?? [];
  const canManage = permissions.includes("presentation:manage");
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);
  const open = isOpenPresentation(item);
  const showComplete = canManage && open && item.version !== null;
  const showCorrect = canManage && open && item.version !== null;
  const showNotify = canManage && open && item.overdue && item.notification !== null && item.notification.status === "DUE";
  // Anular tem permissão própria; o termo é documento do processo (release:process), e anulada não tem termo.
  const showVoid = permissions.includes("presentation:void") && open && item.version !== null;
  // A janela do termo consulta os documentos antes de emitir, e essa consulta exige impound:read.
  const showTerm = permissions.includes("release:process") && permissions.includes("impound:read") && item.state !== "VOIDED";
  if (!showComplete && !showCorrect && !showNotify && !showVoid && !showTerm) return null;

  const toggle = (next: Exclude<Mode, null>) => setMode((current) => (current === next ? null : next));
  const finish = () => {
    setMode(null);
    onDone();
  };

  return (
    <div className="pat-ab-detail-content">
      {showComplete || showCorrect || showVoid || showTerm ? (
        <div className="pat-ab-detail-actions">
          {showComplete ? (
            <button type="button" className={mode === "complete" ? "pat-btn pat-btn--engaged" : "pat-btn pat-btn--primary"} aria-haspopup="dialog" disabled={busy} onClick={() => toggle("complete")}>
              <CheckCircle2 size={14} aria-hidden="true" />
              Marcar como apresentado
            </button>
          ) : null}
          {showCorrect ? (
            <button type="button" className={mode === "correct" ? "pat-btn pat-btn--engaged" : "pat-btn"} aria-haspopup="dialog" disabled={busy} onClick={() => toggle("correct")}>
              <CalendarClock size={14} aria-hidden="true" />
              Corrigir prazo
            </button>
          ) : null}
          {showVoid ? (
            <button type="button" className="pat-btn" aria-haspopup="dialog" disabled={busy} onClick={() => toggle("void")}>
              <Ban size={14} aria-hidden="true" />
              Anular reapresentação
            </button>
          ) : null}
          {showTerm ? (
            <button type="button" className="pat-btn" aria-haspopup="dialog" disabled={busy} onClick={() => toggle("term")}>
              <Printer size={14} aria-hidden="true" />
              Imprimir termo de reapresentação
            </button>
          ) : null}
        </div>
      ) : null}
      {mode === "complete" && showComplete ? <CompleteConfirm key={`${context.tenantId}:${item.id}`} item={item} context={context} onCancel={() => setMode(null)} onDone={finish} onBusy={setBusy} /> : null}
      {mode === "correct" && showCorrect ? <CorrectionForm item={item} context={context} onCancel={() => setMode(null)} onDone={finish} onBusy={setBusy} /> : null}
      {mode === "void" && showVoid ? <VoidDialog key={`${context.tenantId}:${item.id}`} item={item} context={context} onCancel={() => setMode(null)} onDone={finish} onBusy={setBusy} /> : null}
      {mode === "term" && showTerm ? <RepairTermPrint key={JSON.stringify([item.version, item.presentedAt])} item={item} context={context} onClose={() => setMode(null)} /> : null}
      {showNotify && item.notification !== null ? (
        <NotificationActions context={context} processId={item.processId} notificationId={item.notification.id} presentationId={item.id} kind="REPAIR_PRESENTATION_OVERDUE" onDone={onDone} />
      ) : null}
    </div>
  );
}
