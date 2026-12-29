import type { CSSProperties, FormEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../components/ui";
import { formatDocumentBr, normalizeDigits } from "../../../lib/mascaras-br";
import { useUserYardOptions } from "../useUserYardOptions";
import { listProfilesFromApi } from "../../patios/profiles/profiles.service";
import { listBranchesFromApi } from "../../registry/branches/branches.service";
import { isAdministrativeTeam } from "../../registry/teams/teams.adapter";
import { listTeamsFromApi } from "../../registry/teams/teams.service";
import { GRANT_ACCESS_ACTION_LABEL, USER_ROLE_OPTIONS, interpretUserSubmitError, isEmailInGroupError, preserveOrganizationViewRole, userRoleLabel, validateUser } from "../users.adapter";
import { canPersistUserAccessScope, createUser, getUserAccessScope, interpretAccessScopeSaveError, updateUser, updateUserAccessScope } from "../users.service";
import type {
  User,
  UserAccessScopeEntry,
  UserAccessScopeLoadState,
  UserAccessScopeOptionList,
  UserAccessScopeType,
  InvitationStatus,
  UserField,
  UsersApiContext,
  UserWritableStatus,
} from "../users.types";
import { ResendInvitationFlow } from "./ResendInvitationFlow";
import { ResetPasswordFlow } from "./ResetPasswordFlow";
import { ResetSecondFactorFlow } from "./ResetSecondFactorFlow";
import { UserAccessScopeField } from "./UserAccessScopeField";

const FIELD_ID: Record<string, string> = {
  name: "user-field-name",
  email: "user-field-email",
  cpf: "user-field-cpf",
  roles: "user-field-roles",
  status: "user-field-status",
  scope: "user-field-scope",
};

// B-USUARIOS-POR-PATIO F2 — máscara do CPF no cadastro novo: digita, e o campo vira 000.000.000-00 (máx. 11 dígitos).
function cpfInput(value: string): string {
  const digits = normalizeDigits(value).slice(0, 11);
  return formatDocumentBr(digits);
}

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-12)" };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
// B-GRAVE-M11-2FA-RESET — o rodapé do modo de edição passa a ter 4 botões e eles NÃO cabem numa linha.
// Medido no CSS do repositório: `.ui-modal` tem `width: min(420px, 92vw)` e `padding: var(--space-16)`
// (app.css:700-705) => 388 px úteis; `.ui-button` tem `white-space: nowrap` e
// `padding: 0 var(--space-14, 0.875rem)` (28 px), e os 4 rótulos somam bem mais que isso. A quebra
// autorizada pelo plano (§3.5, "permitir quebra se necessário, sem token novo") vem do `flexWrap`: o
// grupo da esquerda fica na 1ª linha e "Cancelar"/"Salvar alterações" na 2ª, ainda à direita.
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)", flexWrap: "wrap", paddingTop: "var(--space-8)", position: "sticky", bottom: 0, background: "var(--surface-panel)" };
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

// B-J2-M09-07 — converte a resposta de um dos quatro serviços de opção (todos com `{ items, source, fallbackReason }`)
// para a forma do campo; cada item vira { id, name } e o `source` (inclusive "fallback") é preservado para o aviso.
function toScopeOptionList(
  data: { readonly items: readonly { id: string; name: string }[]; readonly source: "api" | "mock" | "fallback"; readonly fallbackReason?: string },
): UserAccessScopeOptionList {
  return {
    source: data.source,
    items: data.items.map((item) => ({ id: item.id, name: item.name })),
    fallbackReason: data.fallbackReason,
  };
}

export function UserFormModal({
  user,
  context,
  onClose,
  onSaved,
  onRequestAccessGrant,
  assignableRoles,
  wholeCompany,
}: {
  readonly user: User | null;
  readonly context: UsersApiContext;
  readonly onClose: () => void;
  // B-APP-ORG-2S (S3): a criação devolve a senha provisória UMA vez; quem abriu o formulário a mostra no diálogo dela.
  // B-SENHA-CONVITE (F4): a criação também devolve o resultado do convite por e-mail.
  readonly onSaved: (saved?: User, temporaryPassword?: string, invitationStatus?: InvitationStatus) => void;
  // B-APP-ORG-2S (S3): depois da recusa `email_in_group`, o operador pode dar acesso ao login que já existe no grupo.
  readonly onRequestAccessGrant?: (draft: { readonly email: string; readonly name: string }) => void;
  // B-USUARIOS-POR-PATIO F2 — os perfis que o ator PODE dar (viewer.assignableRoles). Ausente, mostra todos (retrocompat.).
  readonly assignableRoles?: readonly string[] | null;
  // B-USUARIOS-POR-PATIO F2 — quem não vê a empresa inteira não redefine senha nem 2º fator (fica para a S2).
  readonly wholeCompany?: boolean;
}) {
  const isEdit = Boolean(user);
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [cpf, setCpf] = useState("");
  const [roles, setRoles] = useState<string[]>(user?.roles.filter((role) => role !== "organization_view") ?? []);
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
  // B-SENHA-CONVITE (F4) — idem para o reenvio do convite.
  const [resendOpen, setResendOpen] = useState(false);
  // B-J2-M09-07 — escopo de acesso (só modo edição): máquina de estados do GET, entradas controladas do campo e as
  // listas de opção das quatro dimensões (resolvidas pelos serviços reusados; "fallback" vira aviso no campo).
  const [accessScopeLoadState, setAccessScopeLoadState] = useState<UserAccessScopeLoadState>(isEdit ? "loading" : "loaded");
  const [accessScopeEntries, setAccessScopeEntries] = useState<readonly UserAccessScopeEntry[]>([]);
  const [scopeOptionLists, setScopeOptionLists] = useState<Partial<Record<UserAccessScopeType, UserAccessScopeOptionList>>>({});
  // EM-J2-R3 — carga preguiçosa na EDIÇÃO: o campo de escopo só é ABERTO (e só então lê GET + listas) quando o
  // operador expande a seção. Na CRIAÇÃO (B-USUARIOS-POR-PATIO F2) ele já nasce aberto: sem "onde a pessoa trabalha"
  // a pessoa não nasce, então as listas (pátios/filiais/órgãos) carregam junto com o formulário.
  const [scopeOpen, setScopeOpen] = useState(!isEdit);
  const scopeRequested = useRef(false);
  // B-USUARIOS-POR-PATIO F2 — a lista de pátios é lida POR INTEIRO, página a página, com busca (D-6). O hook roda
  // independente da carga das demais listas; a fonte dela compõe o `scopeOptionLists.YARD` na hora de renderizar.
  const yardOptions = useUserYardOptions(context, scopeOpen);

  // Opções = papéis canônicos + eventuais papéis já atribuídos ao usuário fora da lista padrão
  // (para não descartá-los silenciosamente ao editar).
  const roleOptions = useMemo(() => {
    const allowed = assignableRoles && assignableRoles.length > 0 ? new Set(assignableRoles) : null;
    const options = [...USER_ROLE_OPTIONS].filter((option) => !allowed || allowed.has(option.value));
    // Papel que a pessoa já tem, fora da lista padrão (ou fora do que o ator pode dar), não é descartado silenciosamente.
    for (const role of (user?.roles ?? []).filter((value) => value !== "organization_view")) {
      if (!options.some((option) => option.value === role)) options.push({ value: role, label: userRoleLabel(role) });
    }
    return options;
  }, [user, assignableRoles]);

  function toggleRole(role: string) {
    setRoles((current) => (current.includes(role) ? current.filter((value) => value !== role) : [...current, role]));
  }

  // EM-J2-R3 — carga PREGUIÇOSA: o GET de escopo do alvo e as quatro listas de opção só são pedidos quando o campo
  // de escopo é ABERTO no modo de edição (expandir a seção), nunca ao montar a tela, ao abrir o modal de criação ou
  // ao mostrar botões. O ref `scopeRequested` garante que a carga dispare uma única vez, ainda que o efeito rode de
  // novo. Só a leitura do escopo decide a máquina de estados: "loaded" com o desembrulho, "error" se rejeitar. As
  // listas de opção nunca rejeitam (cada serviço degrada para fallback), então o aviso de fonte falha fica no campo.
  useEffect(() => {
    if (!scopeOpen) return;
    if (isEdit && !user) return;
    if (scopeRequested.current) return;
    scopeRequested.current = true;
    let cancelled = false;
    let settled = false;
    setAccessScopeLoadState("loading");
    void (async () => {
      try {
        const [scopes, branches, teams, profiles] = await Promise.all([
          isEdit && user ? getUserAccessScope(context, user.id) : Promise.resolve([] as readonly UserAccessScopeEntry[]),
          listBranchesFromApi(context),
          listTeamsFromApi(context),
          listProfilesFromApi(context),
        ]);
        if (cancelled) return;
        setAccessScopeEntries(scopes);
        setScopeOptionLists({
          BRANCH: toScopeOptionList(branches),
          // Departamento é rótulo administrativo, nunca recorte de acesso (o servidor recusa com 422).
          TEAM: toScopeOptionList({ ...teams, items: teams.items.filter((team) => !isAdministrativeTeam(team)) }),
          AUTHORITY: toScopeOptionList(profiles),
        });
        settled = true;
        setAccessScopeLoadState("loaded");
      } catch {
        settled = true;
        if (!cancelled) setAccessScopeLoadState("error");
      }
    })();
    return () => {
      cancelled = true;
      // Carga interrompida (efeito remontado ou contexto novo) volta a poder ser pedida; senão o campo fica carregando.
      if (!settled) scopeRequested.current = false;
    };
  }, [isEdit, user, context, scopeOpen]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);
    setEmailInGroup(null);

    const draft = { name: name.trim(), email: email.trim(), cpf: normalizeDigits(cpf), roles };
    const errors = validateUser(draft, { isEdit });
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<UserField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    // B-USUARIOS-POR-PATIO F2 — sem o campo de escopo carregado, nem criar (a pessoa nasceria sem "onde trabalha") nem
    // o PUT { scopes: [] } devastador pode disparar. Na criação a seção nasce aberta; na edição, só trava quando aberta.
    if (scopeOpen && !canPersistUserAccessScope(accessScopeLoadState)) return;

    setSaving(true);
    try {
      if (isEdit && user) {
        const updated = await updateUser(context, user.id, { name: draft.name, roles: preserveOrganizationViewRole(draft.roles, user.roles), status });
        // EM-J2-R3 — a escrita do escopo só acontece se a seção foi aberta (scopeOpen). É o SEGUNDO passo: a resposta
        // confirmada substitui o estado local; falha aqui mantém a tela aberta com a mensagem ancorada no campo.
        if (scopeOpen) {
          try {
            const confirmed = await updateUserAccessScope(context, user.id, accessScopeEntries);
            setAccessScopeEntries(confirmed);
          } catch (scopeError) {
            const feedback = interpretAccessScopeSaveError(scopeError);
            setFieldErrors((prev) => ({ ...prev, scope: feedback.message }));
            setServerError(feedback.message);
            focusField("scope");
            return;
          }
        }
        onSaved(updated ?? undefined);
      } else {
        // Na criação só vale empresa inteira, filial e pátio (equipe/órgão ficam para a edição).
        const creationScopes = accessScopeEntries.filter(
          (entry) => entry.scopeType === "ORGANIZATION" || entry.scopeType === "BRANCH" || entry.scopeType === "YARD",
        );
        const created = await createUser(context, {
          name: draft.name,
          email: draft.email,
          cpf: draft.cpf,
          roles: draft.roles,
          status,
          scopes: creationScopes,
        });
        onSaved(created.user ?? undefined, created.temporaryPassword ?? undefined, created.invitationStatus ?? undefined);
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

  if (resendOpen && user) {
    return <ResendInvitationFlow user={user} context={context} onClose={() => setResendOpen(false)} />;
  }

  if (secondFactorResetOpen && user) {
    return <ResetSecondFactorFlow user={user} context={context} onClose={() => setSecondFactorResetOpen(false)} />;
  }

  return (
    <Modal title={isEdit ? "Editar usuário" : "Novo usuário"} size="lg" open onClose={onClose}>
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

          {!isEdit ? (
            <Field
              id={FIELD_ID.cpf}
              label="CPF"
              required
              value={cpf}
              onChange={(value) => setCpf(cpfInput(value))}
              error={fieldErrors.cpf}
              maxLength={14}
              autoComplete="off"
              helper="Somente os 11 dígitos."
            />
          ) : null}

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

          {scopeOpen ? (
            <UserAccessScopeField
              id={FIELD_ID.scope}
              loadState={accessScopeLoadState}
              value={accessScopeEntries}
              optionLists={{
                ...scopeOptionLists,
                YARD: { source: yardOptions.source, items: yardOptions.yards, fallbackReason: yardOptions.error ?? undefined },
              }}
              onChange={(entries) => setAccessScopeEntries(entries)}
              error={fieldErrors.scope}
              wholeCompany={wholeCompany}
            />
          ) : isEdit && user ? (
            <div style={fullWidth}>
              <Button type="button" variant="secondary" onClick={() => setScopeOpen(true)} disabled={saving}>
                Ajustar escopo de acesso
              </Button>
            </div>
          ) : null}
        </div>

        <footer style={footerStyle}>
          {/* B-SENHA-CONVITE (F4): o reenvio segue o alcance de quem pede, por isso não depende da visão da empresa inteira.
              Fora do alcance (`manageable: false` na lista) o servidor recusa, e o botão não aparece. */}
          {isEdit && user && user.manageable !== false ? (
            <Button
              type="button"
              variant="secondary"
              style={wholeCompany !== false ? resetPasswordStyle : resetSecondFactorStyle}
              onClick={() => setResendOpen(true)}
              disabled={saving}
              aria-label={`Reenviar o convite de ${user.name}`}
            >
              Reenviar convite
            </Button>
          ) : null}
          {isEdit && user && wholeCompany !== false ? (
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
          <Button type="submit" disabled={saving || (isEdit && scopeOpen && !canPersistUserAccessScope(accessScopeLoadState))}>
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
