import { Check, FileCheck2, X } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";

import { Alert, Input, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { CHANNEL_OPTIONS, issueTimestamp, todayBusinessDay } from "../notifications.adapter";
import { registerPerformedNotification } from "../notifications.service";
import type { NotificationChannel, NotificationsApiContext } from "../notifications.types";

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "O seu perfil não pode registrar notificações.";
    if (error.status === 409) return "A notificação realizada já foi registrada. Atualize a lista.";
    if (error.status === 422 && error.reason === "proof_required") return "Informe o AR, protocolo ou comprovante exigido pelo canal.";
    return error.safeMessage;
  }
  return "Não foi possível registrar o fato agora. Tente de novo.";
}

export function RegisterPerformedNotificationModal({ context, processId, preferredChannel, onClose, onDone }: {
  readonly context: NotificationsApiContext;
  readonly processId: string;
  readonly preferredChannel?: NotificationChannel | null;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const today = todayBusinessDay();
  const [channel, setChannel] = useState<NotificationChannel>(preferredChannel ?? "POSTAL");
  const [performedOn, setPerformedOn] = useState(today);
  const [reference, setReference] = useState("");
  const [proofUrl, setProofUrl] = useState("");
  const [recipient, setRecipient] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const acceptsReference = channel === "POSTAL" || channel === "SNE";
  const proofReady = acceptsReference ? reference.trim().length > 0 : proofUrl.trim().length > 0;
  const canSubmit = !busy && Boolean(performedOn) && performedOn <= today && proofReady;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await registerPerformedNotification(context, processId, {
        channel,
        issuedAt: issueTimestamp(performedOn) ?? new Date().toISOString(),
        arNumber: acceptsReference ? reference : undefined,
        fileUrl: acceptsReference ? undefined : proofUrl,
        recipientRef: recipient,
        note,
      });
      onDone();
      onClose();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="ui-overlay ui-overlay--center" role="presentation" style={{ zIndex: 1000 }}>
      <section className="ui-modal ui-modal--lg" role="dialog" aria-modal="true" aria-label="Registrar notificação realizada">
        <header>
          <h2>Registrar notificação realizada</h2>
          <button type="button" onClick={onClose} aria-label="Fechar"><X size={18} /></button>
        </header>
        <div className="ui-modal__body">
          <div className="nt-form" data-register-performed={processId}>
        <div className="nt-form__col">
          <Select label="Canal" value={channel} onChange={(event) => setChannel(event.target.value as NotificationChannel)}>
            {CHANNEL_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
          <Input label="Data do fato" type="date" value={performedOn} max={today} onChange={(event) => setPerformedOn(event.target.value)} required />
        </div>
        <div className="nt-form__col">
          {acceptsReference ? (
            <Input label={channel === "POSTAL" ? "Número do AR" : "Protocolo"} value={reference} maxLength={40} onChange={(event) => setReference(event.target.value)} required />
          ) : (
            <Input label="URL do comprovante" type="url" value={proofUrl} maxLength={2000} onChange={(event) => setProofUrl(event.target.value)} required />
          )}
          <Input label="Destinatário (opcional)" value={recipient} maxLength={120} onChange={(event) => setRecipient(event.target.value)} />
        </div>
        <label className="ui-field nt-form__col">
          <span>Observação (opcional)</span>
          <textarea className="ui-input" rows={4} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        <p className="nt-dica nt-form__largo">A data do fato e a data do registro permanecem separadas na trilha.</p>
        {error ? <div className="nt-form__largo" role="alert"><Alert title="Não registrado" tone="danger">{error}</Alert></div> : null}
        <div className="pat-ab-detail-actions nt-form__largo">
          <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void submit()}>
            <Check size={14} aria-hidden="true" /> Confirmar registro
          </button>
          <button type="button" className="pat-btn" disabled={busy} onClick={onClose}>Cancelar</button>
        </div>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}

export function RegisterPerformedNotificationButton({ context, processId, preferredChannel, onDone }: {
  readonly context: NotificationsApiContext;
  readonly processId: string;
  readonly preferredChannel?: NotificationChannel | null;
  readonly onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn pat-btn--primary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <FileCheck2 size={14} aria-hidden="true" /> Registrar notificação realizada
        </button>
      </div>
      {open ? <RegisterPerformedNotificationModal context={context} processId={processId} preferredChannel={preferredChannel} onClose={() => setOpen(false)} onDone={onDone} /> : null}
    </>
  );
}
