import type { CSSProperties, FormEvent } from "react";
import { useEffect, useState } from "react";

import { Alert, Button, Input, Modal } from "../../../components/ui";
import { formatDocumentBr, normalizeDigits } from "../../../lib/mascaras-br";
import { GRANT_ACCESS_ACTION_LABEL, interpretAccessGrantError } from "../users.adapter";
import { canPersistUserAccessScope, grantUserAccess, initialUserAccessScopes, listUserAccessScopeOptions } from "../users.service";
import { useUserYardOptions } from "../useUserYardOptions";
import type { User, UserAccessScopeEntry, UserAccessScopeOptionList, UserAccessScopeType, UsersApiContext } from "../users.types";
import { UserAccessScopeField } from "./UserAccessScopeField";

// B-APP-ORG-2S (S3, plano 1.7.1 §2.1 e 1.8 §3.1) — "Dar acesso a este login neste pátio". Abre depois da recusa
// `email_in_group` da criação: o e-mail é o da tentativa (só leitura) e o operador confirma o nome. O perfil é fixo no
// servidor (Técnico de Campo) e a senha é a que a pessoa já usa: este pátio não gera senha para um login que já existe.
// Nenhuma frase revela o outro pátio (1.7.2 §2.4).
// B-USUARIOS-POR-PATIO F2 — "dar acesso" também grava ONDE a pessoa trabalha (mesma régua da criação): empresa inteira,
// filial ou pátio.

const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const hintStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const NAME_MAX = 160;
const formGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-12)" };

// B-USUARIOS-POR-PATIO F2 — máscara do CPF no "dar acesso" (a rota também exige CPF).
function cpfInput(value: string): string {
  return formatDocumentBr(normalizeDigits(value).slice(0, 11));
}

export function AccessGrantDialog({
  email,
  initialName,
  context,
  wholeCompany,
  onClose,
  onGranted,
}: {
  readonly email: string;
  readonly initialName: string;
  readonly context: UsersApiContext;
  readonly wholeCompany?: boolean;
  readonly onClose: () => void;
  readonly onGranted: (user: User | null) => void;
}) {
  const [name, setName] = useState(initialName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [cpf, setCpf] = useState("");
  const [cpfError, setCpfError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // B-USUARIOS-POR-PATIO F2 — o mesmo "Onde a pessoa trabalha" da criação; a seção nasce aberta (sem alcance o
  // servidor recusa com 422 access_scope_required).
  const [accessScopeLoadState, setAccessScopeLoadState] = useState<"loading" | "loaded" | "error">("loading");
  const [accessScopeEntries, setAccessScopeEntries] = useState<readonly UserAccessScopeEntry[]>([]);
  const [scopeOptionLists, setScopeOptionLists] = useState<Partial<Record<UserAccessScopeType, UserAccessScopeOptionList>>>({});
  const [scopeError, setScopeError] = useState<string>();
  const [scopeAttempt, setScopeAttempt] = useState(0);
  const yardOptions = useUserYardOptions(context);

  useEffect(() => {
    const controller = new AbortController();
    setAccessScopeLoadState("loading");
    void listUserAccessScopeOptions(context, { signal: controller.signal }).then((lists) => {
      if (controller.signal.aborted) return;
      setScopeOptionLists(lists);
      setAccessScopeLoadState("loaded");
    }, () => {
      if (!controller.signal.aborted) setAccessScopeLoadState("error");
    });
    return () => controller.abort();
  }, [context, scopeAttempt]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setServerError(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError("Nome é obrigatório.");
      return;
    }
    if (trimmed.length > NAME_MAX) {
      setNameError(`Nome deve ter no máximo ${NAME_MAX} caracteres.`);
      return;
    }
    const cpfDigits = normalizeDigits(cpf);
    if (!cpfDigits) {
      setCpfError("CPF é obrigatório.");
      return;
    }
    if (cpfDigits.length !== 11) {
      setCpfError("CPF inválido. Use os 11 dígitos.");
      return;
    }
    if (!canPersistUserAccessScope(accessScopeLoadState) || yardOptions.loading) return;
    const creationScopes = initialUserAccessScopes(accessScopeEntries, wholeCompany);
    if (creationScopes.length === 0) {
      setScopeError(wholeCompany === false ? "Selecione pelo menos um pátio." : "Marque onde a pessoa trabalha.");
      return;
    }
    setScopeError(undefined);
    setNameError(null);
    setCpfError(null);
    setSaving(true);
    try {
      const user = await grantUserAccess(context, { email, name: trimmed, cpf: cpfDigits, scopes: creationScopes });
      onGranted(user);
    } catch (error) {
      setServerError(interpretAccessGrantError(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={GRANT_ACCESS_ACTION_LABEL} size="lg" open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <div role="alert">
            <Alert title="Não foi possível dar acesso" tone="danger">
              {serverError}
            </Alert>
          </div>
        ) : null}

        <p style={hintStyle}>
          O login que já existe no grupo passa a ter acesso a este pátio, com o perfil Técnico de Campo. A pessoa entra com a
          mesma senha que já usa.
        </p>

        <div style={formGrid}>
        <Input id="access-grant-email" label="E-mail" type="email" value={email} readOnly disabled />
        <div>
          <Input
            id="access-grant-name"
            label="Nome neste pátio *"
            value={name}
            maxLength={NAME_MAX}
            autoComplete="off"
            required
            aria-required
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? "access-grant-name-error" : undefined}
            onChange={(event) => setName(event.target.value)}
          />
          {nameError ? (
            <small className="form-error" id="access-grant-name-error">
              {nameError}
            </small>
          ) : null}
        </div>

        <div>
          <Input
            id="access-grant-cpf"
            label="CPF *"
            value={cpf}
            maxLength={14}
            autoComplete="off"
            required
            aria-required
            aria-invalid={cpfError ? true : undefined}
            aria-describedby={cpfError ? "access-grant-cpf-error" : undefined}
            onChange={(event) => setCpf(cpfInput(event.target.value))}
            helper="Somente os 11 dígitos."
          />
          {cpfError ? (
            <small className="form-error" id="access-grant-cpf-error">
              {cpfError}
            </small>
          ) : null}
        </div>

        </div>

        <UserAccessScopeField
          id="access-grant-scope"
          loadState={accessScopeLoadState}
          value={accessScopeEntries}
          optionLists={{
            ...scopeOptionLists,
            YARD: { source: yardOptions.source, items: yardOptions.yards, fallbackReason: yardOptions.error ?? undefined },
          }}
          onChange={(entries) => setAccessScopeEntries(entries)}
          wholeCompany={wholeCompany}
          initialAccess
          yardsLoading={yardOptions.loading}
          disabled={saving}
          error={scopeError}
          onRetry={() => { yardOptions.retry(); setScopeAttempt((attempt) => attempt + 1); }}
        />

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving || yardOptions.loading || !canPersistUserAccessScope(accessScopeLoadState)}>
            {saving ? "Dando acesso…" : "Dar acesso"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}