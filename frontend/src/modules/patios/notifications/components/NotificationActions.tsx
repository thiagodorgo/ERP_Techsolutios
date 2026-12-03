import { useState } from "react";

import { Alert, Input, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { CHANNEL_OPTIONS, issueTimestamp, todayBusinessDay } from "../notifications.adapter";
import { issueNotification, issueNotificationEarly, waiveNotification } from "../notifications.service";
import type { NotificationChannel, NotificationKind, NotificationsApiContext } from "../notifications.types";

// B-LEG-M01-08 — registrar a emissão ou a dispensa de uma notificação DEVIDA (impound:notify; o backend recusa quem não
// tem). O destinatário é só um rótulo curto (o backend corta em 120 caracteres): endereço e documento do proprietário
// não entram aqui. A dispensa exige o fundamento escrito.

type Mode = "issue" | "waive" | null;

const RECIPIENT_MAX = 120;
const REASON_MAX = 500;

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "O seu perfil não pode registrar notificações.";
    if (error.status === 409) return "Esta notificação já foi emitida ou dispensada. Atualize a lista.";
    return error.safeMessage;
  }
  return "Não foi possível registrar agora. Tente de novo.";
}

export function NotificationActions({
  context,
  processId,
  notificationId,
  kind,
  preferredChannel,
  onDone,
}: {
  readonly context: NotificationsApiContext;
  readonly processId: string;
  readonly notificationId?: string;
  readonly kind: NotificationKind;
  readonly preferredChannel?: NotificationChannel | null;
  readonly onDone: () => void;
}) {
  const today = todayBusinessDay();
  const [mode, setMode] = useState<Mode>(null);
  const [channel, setChannel] = useState<NotificationChannel>(preferredChannel ?? "POSTAL");
  const [issuedOn, setIssuedOn] = useState(today);
  const [recipient, setRecipient] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === "issue") {
        const issueBody = {
          channel,
          recipientRef: recipient.trim() || undefined,
          // Hora real do ato (a data escolhida fica; a hora não é fabricada — nunca grava instante futuro).
          issuedAt: issueTimestamp(issuedOn),
        };
        if (notificationId) await issueNotification(context, processId, notificationId, issueBody);
        else await issueNotificationEarly(context, processId, { ...issueBody, kind });
      } else if (mode === "waive") {
        if (!notificationId) return;
        await waiveNotification(context, processId, notificationId, reason.trim());
      }
      setMode(null);
      onDone();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = !busy && (mode === "issue" ? Boolean(issuedOn) && issuedOn <= today : reason.trim().length > 0);

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-actions">
        <button type="button" className={mode === "issue" ? "pat-btn pat-btn--engaged" : "pat-btn pat-btn--primary"} aria-expanded={mode === "issue"} onClick={() => setMode(mode === "issue" ? null : "issue")}>
          Registrar emissão
        </button>
        {notificationId ? (
          <button type="button" className={mode === "waive" ? "pat-btn pat-btn--engaged" : "pat-btn"} aria-expanded={mode === "waive"} onClick={() => setMode(mode === "waive" ? null : "waive")}>
            Dispensar
          </button>
        ) : null}
      </div>
      {mode === "issue" ? (
        <>
          <p className="pat-ab-detail-note">O canal mais usado nesta organização já vem selecionado e a data é a de hoje.</p>
          <div className="pat-ab-detail-grid">
            <Select label="Canal" value={channel} onChange={(event) => setChannel(event.target.value as NotificationChannel)}>
              {CHANNEL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <Input label="Data da emissão" type="date" value={issuedOn} max={today} onChange={(event) => setIssuedOn(event.target.value)} required />
            <Input
              label="Destinatário (rótulo curto)"
              helper="Sem endereço nem documento."
              value={recipient}
              maxLength={RECIPIENT_MAX}
              onChange={(event) => setRecipient(event.target.value)}
            />
          </div>
        </>
      ) : null}
      {mode === "waive" ? (
        <label className="ui-field">
          <span>Fundamento da dispensa</span>
          <textarea className="ui-input" rows={3} maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} required />
        </label>
      ) : null}
      {mode ? (
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void submit()}>
            {mode === "issue" ? "Confirmar emissão" : "Confirmar dispensa"}
          </button>
          <button type="button" className="pat-btn" disabled={busy} onClick={() => setMode(null)}>
            Cancelar
          </button>
        </div>
      ) : null}
      {error ? (
        <Alert title="Não registrado" tone="danger">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
