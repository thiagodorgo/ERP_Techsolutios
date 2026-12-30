import { Check, FileText, Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Alert, Input, Modal, Select } from "../../../../components/ui";
import { PresentationProofField } from "../../presentations/components/PresentationProofField";
import { ApiError } from "../../../../services/api/client";
import { CHANNEL_OPTIONS, issueTimestamp, todayBusinessDay } from "../notifications.adapter";
import { fetchRecipientOptions, issueNotification, notifyPresentation, waiveNotification } from "../notifications.service";
import type { NotificationChannel, NotificationKind, NotificationsApiContext, RecipientOption } from "../notifications.types";
import { NotificacaoProprietarioPrint } from "./NotificacaoProprietarioDocument";

// B-LEG-M01-08 — registrar a emissão ou a dispensa de uma notificação DEVIDA (impound:notify; o backend recusa quem não
// tem). A dispensa exige o fundamento escrito.
// B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 2') — "Imprimir notificação" abre o documento no modelo do sistema
// antigo, com a marca e os dados da filial do pátio; o rótulo do destinatário entra na coluna "Proprietário".
// B-LEG-M08-05b (T1, T5) — "Registrar emissão" vira "Registrar envio": o destinatário é escolhido entre as pessoas do
// processo (rótulo mascarado, com o selo "sem endereço") ou "outro destinatário" (rótulo curto), mais o número do AR e
// a observação; o servidor grava a emissão e o envio nº 1 numa transação só. A reapresentação após reparo vencida abre
// "Notificar" com data, canal e observação (o canal "Telefone ou mensagem" não entra: pergunta P4 aberta).

type Mode = "issue" | "waive" | null;

const RECIPIENT_MAX = 120;
const REASON_MAX = 500;
const NOTE_MAX = 500;
const AR_MAX = 40;
const OTHER = "outro";

type Recipients =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "ready"; readonly options: readonly RecipientOption[] }
  | { readonly status: "error" };

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "O seu perfil não pode registrar notificações.";
    if (error.status === 409) return "Esta notificação já foi emitida ou dispensada. Atualize a lista.";
    if (error.status === 422 && error.reason === "recipient_without_address") return "Esta pessoa não tem endereço no cadastro: no canal postal a carta não sai. Corrija o endereço ou escolha outro canal.";
    if (error.status === 400 && error.reason === "invalid_ar_number") return "O número do AR tem só letras e números (até 40).";
    return error.safeMessage;
  }
  return "Não foi possível registrar agora. Tente de novo.";
}

function newActionId(): string {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

type NotificationActionsProps = {
  readonly context: NotificationsApiContext;
  readonly processId: string;
  readonly notificationId: string;
  readonly presentationId?: string;
  readonly kind?: NotificationKind;
  readonly preferredChannel?: NotificationChannel | null;
  readonly onDone: () => void;
};

export function NotificationActions(props: NotificationActionsProps) {
  return <NotificationActionsForm key={`${props.context.tenantId}:${props.processId}:${props.notificationId}:${props.presentationId ?? ""}`} {...props} />;
}

function NotificationActionsForm({ context, processId, notificationId, presentationId, kind, preferredChannel, onDone }: NotificationActionsProps) {
  const presentation = kind === "REPAIR_PRESENTATION_OVERDUE";
  const today = todayBusinessDay();
  const [mode, setMode] = useState<Mode>(null);
  const [channel, setChannel] = useState<NotificationChannel>(presentation ? "IN_PERSON" : (preferredChannel ?? "POSTAL"));
  const [issuedOn, setIssuedOn] = useState(today);
  const [recipientChoice, setRecipientChoice] = useState<string>(OTHER);
  const [recipient, setRecipient] = useState("");
  const [arNumber, setArNumber] = useState("");
  const [note, setNote] = useState("");
  const [selectedProofId, setSelectedProofId] = useState<string>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [recipients, setRecipients] = useState<Recipients>({ status: "idle" });
  const [actionId, setActionId] = useState(newActionId);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // As pessoas do processo são lidas UMA vez, quando o formulário de envio abre pela primeira vez.
  useEffect(() => {
    if (mode !== "issue" || presentation || recipients.status !== "idle") return;
    setRecipients({ status: "loading" });
    fetchRecipientOptions(context, processId)
      .then((options) => {
        if (!mounted.current) return;
        setRecipients({ status: "ready", options });
        const first = options.find((option) => option.role === "OWNER") ?? options[0];
        if (first) setRecipientChoice(first.roleId);
      })
      .catch(() => {
        if (mounted.current) setRecipients({ status: "error" });
      });
  }, [context, mode, presentation, processId, recipients.status]);

  const options = recipients.status === "ready" ? recipients.options : [];
  const chosen = options.find((option) => option.roleId === recipientChoice) ?? null;
  const withoutAddress = channel === "POSTAL" && chosen !== null && !chosen.hasAddress;

  const toggle = (next: Mode) => {
    setError(null);
    setMode(mode === next ? null : next);
    setActionId(newActionId());
    setSelectedProofId(undefined);
  };

  const repairProofReady = Boolean(context.token && note.trim() && selectedProofId);
  const canSubmit = !busy && (mode === "issue"
    ? Boolean(issuedOn) && issuedOn <= today && !withoutAddress && (!presentation || repairProofReady)
    : reason.trim().length > 0);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "issue" && presentation) {
        const occurredAt = issueTimestamp(issuedOn);
        if (!occurredAt || !selectedProofId) return;
        const evidence = { channel, reason: note.trim(), proofId: selectedProofId };
        if (presentationId) {
          await notifyPresentation(context, processId, presentationId, { ...evidence, notificationId, occurredAt });
        } else {
          await issueNotification(context, processId, notificationId, { ...evidence, issuedAt: occurredAt });
        }
      } else if (mode === "issue") {
        await issueNotification(context, processId, notificationId, {
          channel,
          // Hora real do ato (a data escolhida fica; a hora não é fabricada — nunca grava instante futuro).
          issuedAt: issueTimestamp(issuedOn),
          note,
          recipientRoleId: chosen?.roleId,
          recipientLabel: chosen ? undefined : recipient,
          arNumber: channel === "PHONE_MESSAGE" ? undefined : arNumber,
          clientActionId: actionId,
        });
      } else if (mode === "waive") {
        await waiveNotification(context, processId, notificationId, reason.trim());
      }
      if (!mounted.current) return;
      setMode(null);
      onDone();
    } catch (caught) {
      if (mounted.current) setError(errorText(caught));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  // A reapresentação vencida é uma das quatro janelas de "Veículos a apresentar": mesmo molde das outras três.
  const presentationForm = mode === "issue" && presentation;
  const errorNotice = error ? (
    <div role="alert">
      <Alert title="Não registrado" tone="danger">
        {error}
      </Alert>
    </div>
  ) : null;

  const issueLabel = presentation ? "Notificar" : "Registrar envio";

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-actions">
        <button type="button" className={mode === "issue" ? "pat-btn pat-btn--engaged" : "pat-btn pat-btn--primary"} {...(presentation ? { "aria-haspopup": "dialog" as const } : { "aria-expanded": mode === "issue" })} onClick={() => toggle("issue")}>
          <FileText size={14} aria-hidden="true" />
          {issueLabel}
        </button>
        {presentation ? null : (
          <>
            <button type="button" className={mode === "waive" ? "pat-btn pat-btn--engaged" : "pat-btn"} aria-expanded={mode === "waive"} onClick={() => toggle("waive")}>
              Dispensar
            </button>
            <button type="button" className="pat-btn" aria-haspopup="dialog" onClick={() => setPrintOpen(true)}>
              <Printer size={14} aria-hidden="true" />
              Imprimir notificação
            </button>
            <span className="nt-dica">Imprima, poste e depois registre o envio com o número do AR.</span>
          </>
        )}
      </div>
      {mode === "issue" && !presentation ? (
        <div className="nt-form">
          <div className="ui-field nt-form__dest">
            <span id={`dest-${notificationId}`}>Destinatário (pessoas do processo)</span>
            <div className="nt-dest" role="radiogroup" aria-labelledby={`dest-${notificationId}`}>
              {recipients.status === "loading" ? <span className="nt-dica">Carregando as pessoas do processo…</span> : null}
              {recipients.status === "error" ? <span className="nt-dica">Não foi possível carregar as pessoas do processo; use outro destinatário.</span> : null}
              {options.map((option) => (
                <button key={option.roleId} type="button" role="radio" aria-checked={recipientChoice === option.roleId} className="nt-dest__op" onClick={() => setRecipientChoice(option.roleId)}>
                  <span className="nt-dest__r" aria-hidden="true" />
                  {option.label}
                  <span className={option.hasAddress ? "nt-selo nt-selo--ok" : "nt-selo"}>{option.hasAddress ? "com endereço" : "sem endereço"}</span>
                </button>
              ))}
              <button type="button" role="radio" aria-checked={recipientChoice === OTHER} className="nt-dest__op" onClick={() => setRecipientChoice(OTHER)}>
                <span className="nt-dest__r" aria-hidden="true" />
                Outro destinatário (rótulo curto)
              </button>
            </div>
            {recipientChoice === OTHER ? (
              <Input label="Rótulo do destinatário" helper="Sem endereço nem documento." value={recipient} maxLength={RECIPIENT_MAX} onChange={(event) => setRecipient(event.target.value)} />
            ) : null}
            {withoutAddress ? <span className="nt-dica nt-dica--atencao">Esta pessoa está sem endereço no cadastro: no canal postal a carta não sai.</span> : null}
          </div>
          <div className="nt-form__col">
            <Select label="Canal" value={channel} onChange={(event) => setChannel(event.target.value as NotificationChannel)}>
              {CHANNEL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <Input label="Data do envio" type="date" value={issuedOn} max={today} onChange={(event) => setIssuedOn(event.target.value)} required />
          </div>
          <div className="nt-form__col">
            {channel === "PHONE_MESSAGE" ? (
              <span className="nt-dica">Contato manual: registra data e autor, sem número de AR nem retorno postal.</span>
            ) : (
              <Input label="Número do AR" helper="letras e números; espaços saem sozinhos" placeholder="como está no comprovante" maxLength={AR_MAX} value={arNumber} onChange={(event) => setArNumber(event.target.value)} />
            )}
            <Input label="Observação" placeholder="opcional" maxLength={NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
          <p className="nt-dica nt-form__largo">O canal mais usado nesta organização já vem selecionado e a data é a de hoje.</p>
        </div>
      ) : null}
      {mode === "waive" ? (
        <label className="ui-field">
          <span>Fundamento da dispensa</span>
          <textarea className="ui-input" rows={3} maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} required />
        </label>
      ) : null}
      {mode && !presentationForm ? (
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void submit()}>
            <Check size={14} aria-hidden="true" />
            {mode === "issue" ? "Confirmar envio" : "Confirmar dispensa"}
          </button>
          <button type="button" className="pat-btn" disabled={busy} onClick={() => setMode(null)}>
            Cancelar
          </button>
        </div>
      ) : null}
      {presentationForm ? (
        <Modal title="Notificar a reapresentação vencida" open onClose={busy ? undefined : () => setMode(null)} size="lg">
          <div className="pat-ab-detail-content" onKeyDown={(event) => { if (event.key === "Escape" && !busy) setMode(null); }}>
            <div className="nt-form nt-form--reap">
              <Input label="Data" type="date" value={issuedOn} max={today} onChange={(event) => setIssuedOn(event.target.value)} required />
              <Select label="Canal" value={channel} onChange={(event) => setChannel(event.target.value as NotificationChannel)}>
                {CHANNEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <label className="ui-field nt-form__largo">
                <span>Motivo</span>
                <textarea className="ui-input" rows={2} maxLength={REASON_MAX} placeholder="ex.: avisado no balcão" value={note} onChange={(event) => setNote(event.target.value)} required />
              </label>
              <PresentationProofField context={context} entityType={presentationId ? "impound_presentation" : "process_notification"}
                entityId={presentationId ?? notificationId} disabled={busy || !context.token} onProof={setSelectedProofId} />
              <p className="nt-dica nt-form__largo">
                Depois de notificado, o veículo aparece como "Notificado" na lista de veículos a apresentar; ao ser apresentado, como "Notificado e apresentado".
              </p>
            </div>
            {errorNotice}
            <div className="exit-process-footer">
              <button type="button" className="pat-btn" disabled={busy} onClick={() => setMode(null)}>
                Cancelar
              </button>
              <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} aria-busy={busy || undefined} onClick={() => void submit()}>
                <Check size={14} aria-hidden="true" />
                Confirmar notificação
              </button>
            </div>
          </div>
        </Modal>
      ) : errorNotice}
      {printOpen ? (
        <NotificacaoProprietarioPrint context={context} processId={processId} recipientLabel={chosen?.label ?? recipient} onClose={() => setPrintOpen(false)} />
      ) : null}
    </div>
  );
}
