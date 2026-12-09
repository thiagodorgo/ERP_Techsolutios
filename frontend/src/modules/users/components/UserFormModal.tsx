import type { CSSProperties, FormEvent } from "react";
import { useMemo, useState } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../components/ui";
import { GRANT_ACCESS_ACTION_LABEL, USER_ROLE_OPTIONS, interpretUserSubmitError, isEmailInGroupError, userRoleLabel, validateUser } from "../users.adapter";
import { createUser, updateUser } from "../users.service";
import type { User, UserField, UsersApiContext, UserWritableStatus } from "../users.types";
import { ResetPasswordFlow } from "./ResetPasswordFlow";
import { ResetSecondFactorFlow } from "./ResetSecondFactorFlow";

const FIELD_ID: Record<string, string> = {
  name: "user-field-name",
  email: "user-field-email",
  roles: "user-field-roles",
  status: "user-field-status",
};

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-12)" };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
// B-GRAVE-M11-2FA-RESET — o rodapé do modo de edição passa a ter 4 botões e eles NÃO cabem numa linha.
// Medido no CSS do repositório: `.ui-modal` tem `width: min(420px, 92vw)` e `padding: var(--space-16)`
// (app.css:700-705) => 388 px úteis; `.ui-button` tem `white-space: nowrap` e
// `padding: 0 var(--space-14, 0.875rem)` (28 px), e os 4 rótulos somam bem mais que isso. A quebra
// autorizada pelo plano (§3.5, "permitir quebra se necessário, sem token novo") vem do `flexWrap`: o
// grupo da esquerda fica na 1ª linha e "Cancelar"/"Salvar alterações" na 2ª, ainda à direita.
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)", flexWrap: "wrap" };
// B-APP-ORG-2S (S3, Emenda 1.8.3.4 + D-DONO-2111-BOTAO-38):
// "Redefinir senha" no modo de edição, à esquerda do rodapé, com 38 px (altura padrão de `.ui-button`).
const resetPasswordStyle: CSSProperties = { minHeight: 38 };
// B-GRAVE-M11-2FA-RESET — "Redefinir 2º fator" ao lado do "Redefinir senha", fechando o grupo da
// esquerda: o `marginRight: "auto"` vai no ÚLTIMO botão do grupo (antes ia no primeiro, que era único).
const resetSecondFactorStyle: CSSProperties = { marginRight: "auto", minHeight: 38 };
const grantOfferStyle: CSSProperties = { display: "flex", justifyContent: "flex-start", margin: "var(--space-8) 0 var(--space-12)" };
const hintStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const fieldsetStyle: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-6)", padding: "var(--space-10)", margin: 0 };
const legendStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, padding: "0 var(--space-6)" };
const roleGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "var(--space-6)", marginTop: "var(--space-6)" };
// Alvo de toque ≥44px (a11y).
const roleOptionStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 44, cursor: "pointer" };

export function UserFormModal({
  user,
  context,
  onClose,
  onSaved,
  onRequestAccessGrant,
}: {
  readonly user: User | null;
  readonly context: UsersApiContext;
  readonly onClose: () => void;
  // B-APP-ORG-2S (S3): a criação devolve a senha provisória UMA vez; quem abriu o formulário a mostra no diálogo dela.
  readonly onSaved: (saved?: User, temporaryPassword?: string) => void;
  // B-APP-ORG-2S (S3): depois da recusa `email_in_group`, o operador pode dar acesso ao login que já existe no grupo.
  readonly onRequestAccessGrant?: (draft: { readonly email: string; readonly name: string }) => void;
}) {
  const isEdit = Boolean(user);
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [roles, setRoles] = useState<string[]>(user?.roles ?? []);
  const [status, setStatus] = useState<UserWritableStatus>(user?.status === "inactive" ? "inactive" : "active");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<UserField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // O e-mail recusado com `email_in_group` (só ele abre o "Dar acesso"); outra edição do e-mail desarma a oferta.
  const [emailInGroup, setEmailInGroup] = useState<string | null>(null);
  // B-APP-ORG-2S (S3, Emenda 1.8.3.4) — o fluxo de redefinição abre NO LUGAR do formulário e, ao fechar, volta a ele.
  const [resetOpen, setResetOpen] = useState(false);
  // B-GRAVE-M11-2FA-RESET — idem para o 2º fator: abre NO LUGAR do formulário e, ao fechar, volta a ele.
  const [secondFactorResetOpen, setSecondFactorResetOpen] = useState(false);

  // Opções = papéis canônicos + eventuais papéis já atribuídos ao usuário fora da lista padrão
  // (para não descartá-los silenciosamente ao editar).
  const roleOptions = useMemo(() => {
    const options = [...USER_ROLE_OPTIONS];
    for (const role of user?.roles ?? []) {
      if (!options.some((option) => option.value === role)) options.push({ value: role, label: userRoleLabel(role) });
    }
    return options;
  }, [user]);

  function toggleRole(role: string) {
    setRoles((current) => (current.includes(role) ? current.filter((value) => value !== role) : [...current, role]));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);
    setEmailInGroup(null);

    const draft = { name: name.trim(), email: email.trim(), roles };
    const errors = validateUser(draft, { isEdit });
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<UserField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && user) {
        const updated = await updateUser(context, user.id, { name: draft.name, roles: draft.roles, status });
        onSaved(updated ?? undefined);
      } else {
        const created = await createUser(context, { name: draft.name, email: draft.email, roles: draft.roles, status });
        onSaved(created.user ?? undefined, created.temporaryPassword ?? undefined);
      }
    } catch (error) {
      // 400 invalid_role → sob o campo Papéis; 404 → Alerta. Foca o primeiro campo inválido.
      const feedback = interpretUserSubmitError(error, isEdit ? "update" : "create");
      if (!isEdit && isEmailInGroupError(error)) setEmailInGroup(draft.email);
      if (feedback.field) {
        setFieldErrors((prev) => ({ ...prev, [feedback.field as UserField]: feedback.message }));
        focusField(feedback.field as UserField);
      }
      setServerError(feedback.message);
    } finally {
      setSaving(false);
    }
  }

  if (resetOpen && user) {
    return <ResetPasswordFlow user={user} context={context} onClose={() => setResetOpen(false)} />;
  }

  if (secondFactorResetOpen && user) {
    return <ResetSecondFactorFlow user={user} context={context} onClose={() => setSecondFactorResetOpen(false)} />;
  }

  return (
    <Modal title={isEdit ? "Editar usuário" : "Novo usuário"} open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}
        {emailInGroup && emailInGroup === email.trim() && onRequestAccessGrant ? (
          <div style={grantOfferStyle}>
            <Button type="button" variant="secondary" onClick={() => onRequestAccessGrant({ email: emailInGroup, name: name.trim() })}>
              {GRANT_ACCESS_ACTION_LABEL}
            </Button>
          </div>
        ) : null}

        <div style={gridStyle}>
          <Field id={FIELD_ID.name} label="Nome" required value={name} onChange={setName} error={fieldErrors.name} maxLength={160} autoComplete="off" />
          <Field
            id={FIELD_ID.email}
            label="E-mail"
            required
            type="email"
            value={email}
            onChange={setEmail}
            error={fieldErrors.email}
            maxLength={254}
            autoComplete="off"
            disabled={isEdit}
            helper={isEdit ? "O e-mail não pode ser alterado." : undefined}
          />

          <fieldset
            style={{ ...fieldsetStyle, ...fullWidth }}
            aria-invalid={fieldErrors.roles ? true : undefined}
            aria-describedby={fieldErrors.roles ? `${FIELD_ID.roles}-error` : undefined}
          >
            <legend style={legendStyle}>Perfis de acesso *</legend>
            <div style={roleGridStyle}>
              {roleOptions.map((option, index) => (
                <label key={option.value} style={roleOptionStyle}>
                  <input
                    id={index === 0 ? FIELD_ID.roles : undefined}
                    type="checkbox"
                    checked={roles.includes(option.value)}
                    onChange={() => toggleRole(option.value)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
            {fieldErrors.roles ? (
              <small className="form-error" id={`${FIELD_ID.roles}-error`}>
                {fieldErrors.roles}
              </small>
            ) : (
              <small style={hintStyle}>Selecione um ou mais perfis de acesso.</small>
            )}
          </fieldset>

          <div>
            <Select
              id={FIELD_ID.status}
              label="Situação"
              value={status}
              onChange={(event) => setStatus(event.target.value === "inactive" ? "inactive" : "active")}
            >
              <option value="active">Ativo</option>
              <option value="inactive">Inativo</option>
            </Select>
            {fieldErrors.status ? (
              <small className="form-error" id={`${FIELD_ID.status}-error`}>
                {fieldErrors.status}
              </small>
            ) : null}
          </div>
        </div>

        <footer style={footerStyle}>
          {isEdit && user ? (
            <>
              <Button
                type="button"
                variant="secondary"
                style={resetPasswordStyle}
                onClick={() => setResetOpen(true)}
                disabled={saving}
                aria-label={`Redefinir a senha de ${user.name}`}
              >
                Redefinir senha
              </Button>
              <Button
                type="button"
                variant="secondary"
                style={resetSecondFactorStyle}
                onClick={() => setSecondFactorResetOpen(true)}
                disabled={saving}
                aria-label={`Redefinir o 2º fator de ${user.name}`}
              >
                Redefinir 2º fator
              </Button>
            </>
          ) : null}
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar usuário"}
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
  type,
  maxLength,
  autoComplete,
  disabled,
  helper,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly type?: string;
  readonly maxLength?: number;
  readonly autoComplete?: string;
  readonly disabled?: boolean;
  readonly helper?: string;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        type={type}
        value={value}
        maxLength={maxLength}
        autoComplete={autoComplete}
        disabled={disabled}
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

function focusField(field: UserField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
