import { CalendarClock, Check, CheckCircle2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Alert, Input } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { NotificationActions } from "../../notifications/components/NotificationActions";
import { dueAtFromBusinessDay, formatInstantDate } from "../presentations.adapter";
import { PresentationProofField } from "./PresentationProofField";
import { completePresentation, correctPresentation } from "../presentations.service";
import type { PresentationItem, PresentationsApiContext } from "../presentations.types";

// B-RAP-REPARO-REAPRESENTACAO (F2) — as ações do detalhe de "Veículos a apresentar": marcar como apresentado,
// corrigir o prazo e notificar a reapresentação vencida. O gate é a inclusão estrita da permissão da sessão (o mesmo
// predicado do servidor); sem a chave, a ação não existe no DOM. O "apresentado" encerra a obrigação e pede confirmação.
// A correção leva a versão lida quando o formulário abriu: a página se atualiza sozinha, e reler a versão no envio
// sobrescreveria em silêncio a correção de outra pessoa.

type Mode = "complete" | "correct" | null;

const REASON_MIN = 5;
const REASON_MAX = 500;

function presentationErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409 && error.reason === "presentation_version_conflict") return "Outra pessoa alterou este registro. Atualize a lista e corrija de novo.";
    if (error.status === 409 && error.reason === "presentation_closed") return "Esta apresentação já foi encerrada. Atualize a lista.";
    if (error.status === 403) return "O seu perfil não pode registrar esta ação.";
    if (error.status === 404) return "Registro não encontrado.";
    if (error.status === 400) return error.safeMessage;
  }
  return "Não foi possível registrar agora. Tente de novo.";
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

function CompleteConfirm({ item, context, onCancel, onDone, onBusy }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onCancel: () => void; readonly onDone: () => void; readonly onBusy: (busy: boolean) => void }) {
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  useReportBusy(busy, onBusy);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [proofId, setProofId] = useState<string>();
  const canSubmit = Boolean(context.token && reason.trim() && proofId && !busy);
  const confirm = async () => {
    if (!canSubmit || !proofId) return;
    setBusy(true);
    setError(null);
    try {
      await completePresentation(context, item.processId, item.id, {
        occurredAt: new Date().toISOString(), reason: reason.trim(), proofId,
      });
      if (mounted.current) onDone();
    } catch (caught) {
      if (mounted.current) setError(presentationErrorText(caught));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <div className="pat-ab-detail-content">
      <p className="pat-ab-detail-note">Confirmar que o veículo foi apresentado? A obrigação fica encerrada e não volta.</p>
      <label className="ui-field">
        <span>Motivo</span>
        <textarea className="ui-input" rows={2} maxLength={REASON_MAX} value={reason} onChange={event => setReason(event.target.value)} required />
      </label>
      <PresentationProofField context={context} entityType="impound_presentation" entityId={item.id}
        disabled={busy || !context.token} onProof={setProofId} />
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void confirm()}>
          <Check size={14} aria-hidden="true" />
          Confirmar
        </button>
        <button type="button" className="pat-btn" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
      <ErrorNotice message={error} />
    </div>
  );
}

function CorrectionForm({ item, context, onCancel, onDone, onBusy }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onCancel: () => void; readonly onDone: () => void; readonly onBusy: (busy: boolean) => void }) {
  const mounted = useMounted();
  const actionsRef = useRef<HTMLDivElement>(null);
  // O botão de salvar fica à vista assim que o formulário abre.
  useEffect(() => {
    actionsRef.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  // A versão é a do momento em que o formulário abriu; nunca relida de `item` no envio.
  const [expectedVersion] = useState(item.version);
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useReportBusy(busy, onBusy);
  const [error, setError] = useState<string | null>(null);
  const dueAt = dueAtFromBusinessDay(day);
  const trimmed = reason.trim();
  const canSubmit = !busy && dueAt !== null && expectedVersion !== null && trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;

  const submit = async () => {
    if (dueAt === null || expectedVersion === null) return;
    setBusy(true);
    setError(null);
    try {
      await correctPresentation(context, item.processId, item.id, { dueAt, reason: trimmed, expectedVersion });
      if (mounted.current) onDone();
    } catch (caught) {
      if (mounted.current) setError(presentationErrorText(caught));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="pat-ab-detail-content">
      <div className="nt-form">
        <label className="ui-field">
          <span>Motivo</span>
          <textarea className="ui-input" rows={2} maxLength={REASON_MAX} placeholder="ex.: termo retificado" value={reason} onChange={(event) => setReason(event.target.value)} required />
          <small>{`${trimmed.length}/${REASON_MAX} caracteres · mínimo ${REASON_MIN}`}</small>
        </label>
        <Input label="Novo prazo" type="date" value={day} onChange={(event) => setDay(event.target.value)} required />
        <div className="ui-field">
          <span>Prazo atual</span>
          <strong>{formatInstantDate(item.dueAt)}</strong>
          <small>O novo prazo vale até o fim do dia escolhido.</small>
        </div>
      </div>
      <div className="pat-ab-detail-actions" ref={actionsRef}>
        <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void submit()}>
          <Check size={14} aria-hidden="true" />
          Salvar o novo prazo
        </button>
        <button type="button" className="pat-btn" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
      <ErrorNotice message={error} />
    </div>
  );
}

export function PresentationActions({ item, context, onDone }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onDone: () => void }) {
  const permissions = context.permissions ?? [];
  const canManage = permissions.includes("presentation:manage");
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);
  const open = item.state === "OPEN" || item.state === "OVERDUE" || item.state === "NOTIFIED";
  const showComplete = canManage && open;
  const showCorrect = canManage && open && item.version !== null;
  const showNotify = canManage && open && item.overdue && item.notification !== null && item.notification.status === "DUE";
  if (!showComplete && !showCorrect && !showNotify) return null;

  const toggle = (next: Exclude<Mode, null>) => setMode((current) => (current === next ? null : next));
  const finish = () => {
    setMode(null);
    onDone();
  };

  return (
    <div className="pat-ab-detail-content">
      {showComplete || showCorrect ? (
        <div className="pat-ab-detail-actions">
          {showComplete ? (
            <button type="button" className={mode === "complete" ? "pat-btn pat-btn--engaged" : "pat-btn pat-btn--primary"} aria-expanded={mode === "complete"} disabled={busy} onClick={() => toggle("complete")}>
              <CheckCircle2 size={14} aria-hidden="true" />
              Marcar como apresentado
            </button>
          ) : null}
          {showCorrect ? (
            <button type="button" className={mode === "correct" ? "pat-btn pat-btn--engaged" : "pat-btn"} aria-expanded={mode === "correct"} disabled={busy} onClick={() => toggle("correct")}>
              <CalendarClock size={14} aria-hidden="true" />
              Corrigir prazo
            </button>
          ) : null}
        </div>
      ) : null}
      {mode === "complete" && showComplete ? <CompleteConfirm key={`${context.tenantId}:${item.id}`} item={item} context={context} onCancel={() => setMode(null)} onDone={finish} onBusy={setBusy} /> : null}
      {mode === "correct" && showCorrect ? <CorrectionForm item={item} context={context} onCancel={() => setMode(null)} onDone={finish} onBusy={setBusy} /> : null}
      {showNotify && item.notification !== null ? (
        <NotificationActions context={context} processId={item.processId} notificationId={item.notification.id} presentationId={item.id} kind="REPAIR_PRESENTATION_OVERDUE" onDone={onDone} />
      ) : null}
    </div>
  );
}
