import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Checkbox, Input, Modal } from "../../../../components/ui";
import { validateFaq } from "../faq.adapter";
import { createFaq, updateFaq } from "../faq.service";
import type { FaqApiContext, FaqCreatePayload, FaqField, FaqItem } from "../faq.types";

const FIELD_ID: Record<string, string> = {
  topic: "faq-field-topic",
  subject: "faq-field-subject",
  answer: "faq-field-answer",
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "var(--space-12)",
};
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

export function FaqFormModal({
  faq,
  context,
  onClose,
  onSaved,
}: {
  readonly faq: FaqItem | null;
  readonly context: FaqApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: FaqItem) => void;
}) {
  const isEdit = Boolean(faq);
  const [topic, setTopic] = useState(faq?.topic ?? "");
  const [subject, setSubject] = useState(faq?.subject ?? "");
  const [answer, setAnswer] = useState(faq?.answer ?? "");
  const [isActive, setIsActive] = useState(faq?.isActive ?? true);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FaqField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function buildPayload(): FaqCreatePayload {
    return {
      topic: topic.trim(),
      subject: subject.trim(),
      answer: answer.trim(),
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const payload = buildPayload();
    const errors = validateFaq(payload);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<FaqField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && faq) {
        const updated = await updateFaq(context, faq.id, { ...payload, isActive });
        onSaved(updated ?? undefined);
      } else {
        const created = await createFaq(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      setServerError(error instanceof Error ? error.message : "Não foi possível salvar a dúvida.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar dúvida" : "Nova dúvida"} open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div style={fullWidth}>
            <Field
              id={FIELD_ID.topic}
              label="Tópico"
              required
              value={topic}
              onChange={setTopic}
              error={fieldErrors.topic}
              maxLength={120}
              autoComplete="off"
              helper="Área em que a dúvida se encaixa (ex.: Guincho)."
            />
          </div>

          <div style={fullWidth}>
            <Field
              id={FIELD_ID.subject}
              label="Assunto"
              required
              value={subject}
              onChange={setSubject}
              error={fieldErrors.subject}
              maxLength={200}
              autoComplete="off"
              helper="Resumo da pergunta."
            />
          </div>

          <label className="ui-field" style={fullWidth}>
            <span>Resposta *</span>
            <textarea
              id={FIELD_ID.answer}
              className="ui-input"
              style={{ minHeight: 120, padding: "var(--space-10)", resize: "vertical" }}
              rows={5}
              value={answer}
              maxLength={20000}
              onChange={(event) => setAnswer(event.target.value)}
              aria-required
              aria-invalid={fieldErrors.answer ? true : undefined}
              aria-describedby={fieldErrors.answer ? `${FIELD_ID.answer}-error` : undefined}
            />
            {fieldErrors.answer ? (
              <small className="form-error" id={`${FIELD_ID.answer}-error`}>
                {fieldErrors.answer}
              </small>
            ) : null}
          </label>

          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label="Dúvida ativa" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar dúvida"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  error,
  required,
  maxLength,
  autoComplete,
  helper,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly autoComplete?: string;
  readonly helper?: string;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        value={value}
        maxLength={maxLength}
        autoComplete={autoComplete}
        helper={helper}
        required={required}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

function focusField(field: FaqField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
