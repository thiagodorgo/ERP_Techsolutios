import { CalendarClock, Send, Users } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { StatePanel } from "../../../components/patterns";
import { Alert, Button, Checkbox, Input, Modal, Select, Skeleton } from "../../../components/ui";
import type { NotificationApiContext } from "../notification.types";
import {
  interpretCreateError,
  getSourceTypeLabel,
  REMIND_BEFORE_OPTIONS,
  validateScheduledNotification,
  VISIBILITY_OPTIONS,
} from "../scheduled-notification.adapter";
import { createScheduledNotification, listRecipientCandidates } from "../scheduled-notification.service";
import type {
  RecipientOption,
  ScheduledNotificationSourceType,
  ScheduledNotificationView,
  ScheduledNotificationVisibility,
} from "../scheduled-notification.types";

// Ω4C PR-04 (D-Ω4C-NOTIF-CENTRAL-SPLIT) — popup REUTILIZÁVEL de criação de notificação agendada. Recria o
// COMPORTAMENTO do modal "Cadastrar notificação (avulsa)" do AutEM (Data e Hora* · Antecedência · Título* ·
// Mensagem* · Tipo* PRIVADA/PÚBLICA/PERSONALIZADA, com picker de destinatários no PERSONALIZADA) no visual do
// ERP. Manutenção (PR-06) e Multa/Seguro (PR-09) vão invocá-lo depois via as props `defaults`/`source`.
// Modal com SEÇÕES tituladas (Quando · Conteúdo · Destinatários). §2.8: picker só nome/id. Feedback inline por
// componentes de estado da biblioteca (o design system não tem toast).

function SectionTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <h3 className="pat-notifications-section-title">
      {icon}
      {children}
    </h3>
  );
}

// ── View pura (SSR-testável; totalmente controlada pelo container) ────────────────
export type CreateNotificationFormProps = {
  readonly notifyAt: string;
  readonly remindBefore: string;
  readonly title: string;
  readonly message: string;
  readonly visibility: ScheduledNotificationVisibility;
  readonly recipients: readonly RecipientOption[];
  readonly recipientsLoading: boolean;
  readonly recipientsUnavailable: boolean;
  readonly selectedRecipientIds: readonly string[];
  readonly feedback: { readonly tone: "success" | "danger"; readonly message: string } | null;
  readonly fieldError: string | null;
  readonly busy: boolean;
  readonly titleRef?: Ref<HTMLInputElement>;
  readonly onNotifyAtChange: (value: string) => void;
  readonly onRemindBeforeChange: (value: string) => void;
  readonly onTitleChange: (value: string) => void;
  readonly onMessageChange: (value: string) => void;
  readonly onVisibilityChange: (value: ScheduledNotificationVisibility) => void;
  readonly onToggleRecipient: (id: string) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
};

export function CreateNotificationForm({
  notifyAt,
  remindBefore,
  title,
  message,
  visibility,
  recipients,
  recipientsLoading,
  recipientsUnavailable,
  selectedRecipientIds,
  feedback,
  fieldError,
  busy,
  titleRef,
  onNotifyAtChange,
  onRemindBeforeChange,
  onTitleChange,
  onMessageChange,
  onVisibilityChange,
  onToggleRecipient,
  onSubmit,
  onCancel,
}: CreateNotificationFormProps) {
  const selectedHint = visibility === "custom" ? `${selectedRecipientIds.length} destinatário(s) selecionado(s)` : null;

  return (
    <form
      className="pat-notifications-form pat-notifications-form--landscape"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {feedback ? (
        feedback.tone === "success" ? <Alert title="Tudo certo" tone="info">{feedback.message}</Alert>
          : <StatePanel embedded tone="error" title="Ação não concluída" detail={feedback.message} />
      ) : null}
      {fieldError ? (
        <StatePanel embedded tone="error" title="Revise os campos" detail={fieldError} />
      ) : null}

      {/* Seção 1 — Quando */}
      <section className="pat-notifications-section">
        <SectionTitle icon={<CalendarClock size={14} aria-hidden />}>Quando</SectionTitle>
        <div className="pat-damages-field-grid">
          <Input
            label="Data e Hora *"
            type="datetime-local"
            value={notifyAt}
            onChange={(event) => onNotifyAtChange(event.target.value)}
          />
          <Select label="Antecedência" value={remindBefore} onChange={(event) => onRemindBeforeChange(event.target.value)}>
            {REMIND_BEFORE_OPTIONS.map((option) => (
              <option key={option.value || "none"} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>
        <p className="pat-notifications-hint">A antecedência gera um lembrete antes da data e hora escolhidas.</p>
      </section>

      {/* Seção 2 — Conteúdo */}
      <section className="pat-notifications-section">
        <SectionTitle icon={<Send size={14} aria-hidden />}>Conteúdo</SectionTitle>
        <label className="ui-field">
          <span>Título *</span>
          <input
            className="ui-input"
            value={title}
            maxLength={200}
            autoComplete="off"
            ref={titleRef}
            onChange={(event) => onTitleChange(event.target.value)}
          />
        </label>
        <label className="ui-field">
          <span>Mensagem *</span>
          <textarea
            className="ui-input pat-notifications-message"
            value={message}
            maxLength={2000}
            rows={3}
            onChange={(event) => onMessageChange(event.target.value)}
          />
        </label>
      </section>

      {/* Seção 3 — Destinatários */}
      <section className="pat-notifications-section">
        <SectionTitle icon={<Users size={14} aria-hidden />}>Destinatários</SectionTitle>
        <Select
          label="Tipo *"
          value={visibility}
          onChange={(event) => onVisibilityChange(event.target.value as ScheduledNotificationVisibility)}
        >
          {VISIBILITY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {`${option.label} — ${option.hint}`}
            </option>
          ))}
        </Select>

        {visibility === "custom" ? (
          <div className="pat-notifications-picker" role="group" aria-label="Selecionar destinatários">
            {recipientsUnavailable ? (
              <StatePanel embedded tone="error" title="Destinatários indisponíveis" detail="Não foi possível carregar os usuários da organização agora. Tente novamente mais tarde." />
            ) : recipientsLoading ? (
              <Skeleton lines={3} />
            ) : recipients.length === 0 ? (
              <StatePanel embedded tone="empty" title="Nenhum usuário disponível" detail="Não há usuários ativos para selecionar nesta organização." />
            ) : (
              recipients.map((recipient) => (
                <Checkbox
                  key={recipient.id}
                  label={recipient.name}
                  checked={selectedRecipientIds.includes(recipient.id)}
                  onChange={() => onToggleRecipient(recipient.id)}
                />
              ))
            )}
          </div>
        ) : null}
        {selectedHint ? <p className="pat-notifications-hint">{selectedHint}</p> : null}
      </section>

      <div className="pat-notifications-actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "Agendando…" : "Agendar notificação"}
        </Button>
      </div>
    </form>
  );
}

// ── Container: estado do formulário + Modal + submit ao backend ──────────────────
export type CreateNotificationDialogProps = {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly context: NotificationApiContext;
  readonly onCreated?: (created: ScheduledNotificationView) => void;
  // Consumidores (Manutenção/Multa/Seguro) pré-preenchem o conteúdo e amarram a fonte (contrato foundation).
  readonly defaults?: { readonly title?: string; readonly message?: string; readonly notifyAt?: string };
  readonly source?: { readonly sourceType?: ScheduledNotificationSourceType; readonly sourceId?: string };
};

export function CreateNotificationDialog({ open, onClose, context, onCreated, defaults, source }: CreateNotificationDialogProps) {
  const [notifyAt, setNotifyAt] = useState(defaults?.notifyAt ?? "");
  const [remindBefore, setRemindBefore] = useState("");
  const [title, setTitle] = useState(defaults?.title ?? "");
  const [message, setMessage] = useState(defaults?.message ?? "");
  const [visibility, setVisibility] = useState<ScheduledNotificationVisibility>("private");
  const [recipients, setRecipients] = useState<RecipientOption[]>([]);
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [recipientsUnavailable, setRecipientsUnavailable] = useState(false);
  const [recipientsLoaded, setRecipientsLoaded] = useState(false);
  const [selectedRecipientIds, setSelectedRecipientIds] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ tone: "success" | "danger"; message: string } | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  // A11y — foco no primeiro campo textual ao abrir.
  useEffect(() => {
    if (open) titleRef.current?.focus();
  }, [open]);

  // Carrega candidatos a destinatário SÓ quando o Tipo vira PERSONALIZADA (reuso de GET /users; §2.8 nome/id).
  useEffect(() => {
    if (!open || visibility !== "custom" || recipientsLoaded) return;
    let active = true;
    setRecipientsLoading(true);
    listRecipientCandidates(context)
      .then((result) => {
        if (!active) return;
        setRecipients(result.items);
        setRecipientsUnavailable(result.unavailable);
        setRecipientsLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setRecipients([]);
        setRecipientsUnavailable(true);
        setRecipientsLoaded(true);
      })
      .finally(() => {
        if (active) setRecipientsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, visibility, recipientsLoaded, context]);

  const toggleRecipient = useCallback((id: string) => {
    setSelectedRecipientIds((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  }, []);

  function resetForm() {
    setNotifyAt(defaults?.notifyAt ?? "");
    setRemindBefore("");
    setTitle(defaults?.title ?? "");
    setMessage(defaults?.message ?? "");
    setVisibility("private");
    setSelectedRecipientIds([]);
    setFieldError(null);
  }

  async function handleSubmit() {
    if (source?.sourceType && source.sourceType !== "manual" && !source.sourceId) {
      setFieldError("Abra o agendamento a partir do cadastro de origem.");
      setFeedback(null);
      return;
    }
    const problems = validateScheduledNotification({ title, message, notifyAt, visibility, selectedRecipientIds });
    if (problems.length > 0) {
      setFieldError(problems[0]);
      setFeedback(null);
      return;
    }
    setFieldError(null);
    setFeedback(null);
    setBusy(true);
    try {
      const created = await createScheduledNotification(context, {
        title,
        message,
        notifyAt,
        remindBeforeMinutes: remindBefore ? Number(remindBefore) : null,
        visibility,
        customRecipientIds: visibility === "custom" ? selectedRecipientIds : undefined,
        sourceType: source?.sourceType,
        sourceId: source?.sourceId,
      });
      setFeedback({ tone: "success", message: "Notificação agendada com sucesso." });
      resetForm();
      if (created) onCreated?.(created);
    } catch (err) {
      setFeedback({ tone: "danger", message: interpretCreateError(err) });
    } finally {
      setBusy(false);
    }
  }

  function handleClose() {
    setFeedback(null);
    setFieldError(null);
    onClose();
  }

  return (
    <Modal title="Nova notificação" size="lg" open={open} onClose={handleClose}>
      <p>Origem: {getSourceTypeLabel(source?.sourceType ?? "manual")}</p>
      <CreateNotificationForm
        notifyAt={notifyAt}
        remindBefore={remindBefore}
        title={title}
        message={message}
        visibility={visibility}
        recipients={recipients}
        recipientsLoading={recipientsLoading}
        recipientsUnavailable={recipientsUnavailable}
        selectedRecipientIds={selectedRecipientIds}
        feedback={feedback}
        fieldError={fieldError}
        busy={busy}
        titleRef={titleRef}
        onNotifyAtChange={setNotifyAt}
        onRemindBeforeChange={setRemindBefore}
        onTitleChange={setTitle}
        onMessageChange={setMessage}
        onVisibilityChange={(value) => {
          setVisibility(value);
          setFieldError(null);
        }}
        onToggleRecipient={toggleRecipient}
        onSubmit={() => void handleSubmit()}
        onCancel={handleClose}
      />
    </Modal>
  );
}

export default CreateNotificationDialog;
