// B-CADASTROS-COMPLETOS F11a (tela) — a janela em paisagem (D-DONO-1112-POPUP-PAISAGEM) em que a pessoa completa os
// próprios dados. Só apresentação e estado do formulário; quem fala com o servidor e com a sessão é o `PersonalDataGate`.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { Alert, Button, Input, Modal } from "../../../components/ui";
import {
  NOTHING_TO_SEND_MESSAGE,
  PERSONAL_FIELD_LABELS,
  buildPatch,
  formatCpfTyping,
  formatDeadline,
  formatPhoneTyping,
  type PersonalDataPending,
  type PersonalErrors,
  type PersonalField,
  type PersonalValues,
} from "../personal-data";
import type { PersonalFailure } from "../personal-data.errors";

export type PersonalDataDialogProps = {
  readonly pending: PersonalDataPending;
  readonly initial: PersonalValues;
  /** Envia o que foi preenchido. Devolve a recusa, ou nada quando o servidor gravou. */
  readonly onSubmit: (patch: PersonalValues) => Promise<PersonalFailure | null>;
  readonly onDefer: () => void;
  readonly onSignOut?: () => void;
  readonly managedUserName?: string;
};

const INPUT_PROPS: Readonly<Record<PersonalField, { type: string; autoComplete: string; inputMode?: "numeric" | "tel" | "email"; placeholder?: string }>> = {
  name: { type: "text", autoComplete: "name" },
  email: { type: "email", autoComplete: "email", inputMode: "email" },
  cpf: { type: "text", autoComplete: "off", inputMode: "numeric", placeholder: "000.000.000-00" },
  phone: { type: "tel", autoComplete: "tel-national", inputMode: "tel", placeholder: "(00) 00000-0000" },
};

const HELPERS: Readonly<Partial<Record<PersonalField, string>>> = {
  name: "Confira e corrija se precisar.",
  email: "Este é o seu e-mail de entrada. Se estiver errado, fale com quem administra os usuários.",
  phone: "Com o DDD.",
};

function format(field: PersonalField, value: string): string {
  if (field === "cpf") return formatCpfTyping(value);
  if (field === "phone") return formatPhoneTyping(value);
  return value;
}

export function PersonalDataDialog({ pending, initial, onSubmit, onDefer, onSignOut, managedUserName }: PersonalDataDialogProps) {
  const [values, setValues] = useState<PersonalValues>(initial);
  const [errors, setErrors] = useState<PersonalErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [savedPart, setSavedPart] = useState(false);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // Campo recusado pelo servidor: o foco vai para ele depois que a tela o destrava.
  const [refused, setRefused] = useState<PersonalField | null>(null);

  const fields = pending.falta;

  // O foco entra no primeiro campo vazio; a lista muda depois de um envio parcial.
  const fieldsKey = fields.join(",");
  useEffect(() => {
    const inputs = Array.from(formRef.current?.querySelectorAll("input") ?? []);
    (inputs.find((input) => !input.value) ?? inputs[0])?.focus?.();
  }, [fieldsKey]);

  function focusField(field: PersonalField) {
    formRef.current?.querySelector<HTMLInputElement>(`input[name="${field}"]`)?.focus?.();
  }

  useEffect(() => {
    if (!refused || busy) return;
    focusField(refused);
    setRefused(null);
  }, [refused, busy]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const { patch, errors: invalid } = buildPatch(fields, values);
    setErrors(invalid);
    setFormError(null);
    setSavedPart(false);
    const firstInvalid = fields.find((field) => invalid[field]);
    if (firstInvalid) {
      focusField(firstInvalid);
      return;
    }
    if (Object.keys(patch).length === 0) {
      setFormError(NOTHING_TO_SEND_MESSAGE);
      return;
    }
    setBusy(true);
    const failure = await onSubmit(patch);
    setBusy(false);
    if (!failure) {
      setSavedPart(true);
      return;
    }
    setErrors(failure.fields ?? {});
    setFormError(failure.form ?? null);
    setRefused(fields.find((field) => failure.fields?.[field]) ?? null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    // Ctrl+K (busca) não abre por cima desta janela.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape" && (managedUserName || !pending.bloqueado)) {
      event.stopPropagation();
      onDefer();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = formRef.current?.closest('[role="dialog"]');
    const focusables = Array.from(dialog?.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])") ?? []);
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const title = managedUserName ? `Completar dados de ${managedUserName}`
    : pending.bloqueado ? "Complete os seus dados para continuar" : "Complete os seus dados";

  return (
    <Modal title={title} open size="lg" onClose={pending.bloqueado && !managedUserName ? undefined : onDefer}>
      <form className="dados-pessoais" ref={formRef} onSubmit={(event) => void submit(event)} onKeyDown={onKeyDown} noValidate>
        {managedUserName ? null : pending.bloqueado ? (
          <Alert title="O prazo terminou" tone="warning">
            {pending.prazoEm ? `O prazo foi até ${formatDeadline(pending.prazoEm)} (horário de São Paulo). ` : ""}
            Para voltar a usar o sistema, complete os dados abaixo.
          </Alert>
        ) : (
          <p className="dados-pessoais__prazo">
            {pending.prazoEm ? (
              <>
                Você pode completar depois, até <strong>{formatDeadline(pending.prazoEm)}</strong> (horário de São Paulo). Depois disso, o
                sistema só abre com os dados completos.
              </>
            ) : (
              "Faltam alguns dados no seu cadastro. Você pode completar agora ou depois."
            )}
          </p>
        )}

        {savedPart ? (
          <p className="dados-pessoais__salvo" role="status">
            Dados salvos. Ainda falta: {fields.map((field) => PERSONAL_FIELD_LABELS[field]).join(", ")}.
          </p>
        ) : null}

        <div className="dados-pessoais__campos">
          {fields.map((field) => (
            <div key={field} className="dados-pessoais__campo">
              <Input
                {...INPUT_PROPS[field]}
                name={field}
                label={PERSONAL_FIELD_LABELS[field]}
                value={values[field] ?? ""}
                disabled={busy}
                // O e-mail só se confirma: trocá-lo não é por esta janela (o servidor recusa).
                readOnly={field === "email"}
                aria-invalid={errors[field] ? true : undefined}
                aria-describedby={errors[field] ? `dados-pessoais-erro-${field}` : HELPERS[field] ? `dados-pessoais-ajuda-${field}` : undefined}
                onChange={(event) => {
                  const next = format(field, event.target.value);
                  setValues((current) => ({ ...current, [field]: next }));
                  setErrors((current) => ({ ...current, [field]: undefined }));
                }}
              />
              {errors[field] ? (
                <small id={`dados-pessoais-erro-${field}`} className="dados-pessoais__erro" role="alert">
                  {errors[field]}
                </small>
              ) : HELPERS[field] ? (
                <small id={`dados-pessoais-ajuda-${field}`} className="dados-pessoais__ajuda">{field === "email" && managedUserName ? "Confira o e-mail atual do cadastro." : HELPERS[field]}</small>
              ) : null}
            </div>
          ))}
        </div>

        {formError ? (
          <p className="dados-pessoais__erro" role="alert">
            {formError}
          </p>
        ) : null}

        <footer className="dados-pessoais__rodape">
          {pending.bloqueado && !managedUserName ? (
            <Button type="button" variant="ghost" onClick={onSignOut} disabled={busy}>
              Sair
            </Button>
          ) : (
            <Button type="button" variant="ghost" onClick={onDefer} disabled={busy}>
              {managedUserName ? "Fechar" : "Completar depois"}
            </Button>
          )}
          <Button type="submit" disabled={busy}>
            {busy ? "Salvando…" : "Salvar"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
