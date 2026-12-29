// B-CADASTROS F11 (tela) — o gestor completa os dados de quem não tem login. Janela em paisagem, só os campos que faltam.
import { useRef, useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import {
  CPF_INVALID_MESSAGE,
  NETWORK_MESSAGE,
  NOTHING_TO_SEND_MESSAGE,
  PERSONAL_FIELD_LABELS,
  buildPatch,
  formatCpfTyping,
  formatPhoneTyping,
  type PersonalErrors,
  type PersonalField,
  type PersonalValues,
} from "../../personal-data/personal-data";
import type { UserPersonalPending } from "../personal-data-status";
import { completeUserPersonalData } from "../users.service";
import type { User, UsersApiContext } from "../users.types";

function refusal(error: unknown): { fields?: PersonalErrors; form?: string } {
  if (!(error instanceof ApiError)) return { form: NETWORK_MESSAGE };
  switch (error.reason ?? error.code) {
    case "cpf_invalido":
      return { fields: { cpf: CPF_INVALID_MESSAGE } };
    case "cpf_already_used":
      return { fields: { cpf: "Este CPF já está cadastrado para outra pessoa da organização." } };
    case "personal_data_login_already_configured":
      return { form: "Esta pessoa já tem acesso próprio e completa os dados ao entrar." };
    case "personal_data_not_pending":
      return { form: "O cadastro desta pessoa já está completo." };
    case "email_confirmation_mismatch":
      return { form: "O e-mail desta pessoa mudou. Feche e abra a janela de novo." };
    case "target_not_manageable":
    case "user_not_found":
      return { form: "Esta pessoa está fora do seu alcance de gestão." };
    default:
      return { form: "Não foi possível salvar agora. Tente de novo em instantes." };
  }
}

const START: Readonly<Record<PersonalField, (user: User) => string>> = {
  name: (user) => user.name,
  email: (user) => user.email,
  cpf: () => "",
  phone: () => "",
};

export function CompletePersonalDataDialog({
  user,
  pending,
  context,
  onClose,
  onSaved,
}: {
  readonly user: User;
  readonly pending: UserPersonalPending;
  readonly context: UsersApiContext;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [values, setValues] = useState<PersonalValues>(() => Object.fromEntries(pending.falta.map((field) => [field, START[field](user)])));
  const [errors, setErrors] = useState<PersonalErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const { patch, errors: invalid } = buildPatch(pending.falta, values);
    setErrors(invalid);
    setFormError(null);
    if (Object.keys(invalid).length) return;
    if (!Object.keys(patch).length) {
      setFormError(NOTHING_TO_SEND_MESSAGE);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      await completeUserPersonalData(context, user.id, patch);
      onSaved();
    } catch (error) {
      const failure = refusal(error);
      setErrors(failure.fields ?? {});
      setFormError(failure.form ?? null);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal title={`Completar dados de ${user.name}`} open onClose={onClose}>
      <form onSubmit={(event) => void submit(event)} noValidate>
        {formError ? (
          <div role="alert">
            <Alert title="Não foi possível salvar" tone="danger">
              {formError}
            </Alert>
          </div>
        ) : null}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-16)" }}>
          {pending.falta.map((field) => (
            <div key={field}>
              <Input
                id={`complete-personal-${field}`}
                name={field}
                label={PERSONAL_FIELD_LABELS[field]}
                value={values[field] ?? ""}
                readOnly={field === "email"}
                inputMode={field === "cpf" ? "numeric" : field === "phone" ? "tel" : undefined}
                onChange={(event) => {
                  const typed = event.target.value;
                  setValues((current) => ({ ...current, [field]: field === "cpf" ? formatCpfTyping(typed) : field === "phone" ? formatPhoneTyping(typed) : typed }));
                }}
              />
              {errors[field] ? (
                <small className="form-error" role="alert">
                  {errors[field]}
                </small>
              ) : null}
            </div>
          ))}
        </div>
        <footer style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-12)", marginTop: "var(--space-20)" }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Salvando…" : "Salvar dados"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
