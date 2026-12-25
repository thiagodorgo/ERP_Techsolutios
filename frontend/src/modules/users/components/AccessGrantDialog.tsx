import type { CSSProperties, FormEvent } from "react";
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Input, Modal } from "../../../components/ui";
import { formatDocumentBr, normalizeDigits } from "../../../lib/mascaras-br";
import { listProfilesFromApi } from "../../patios/profiles/profiles.service";
import { listBranchesFromApi } from "../../registry/branches/branches.service";
import { isAdministrativeTeam } from "../../registry/teams/teams.adapter";
import { listTeamsFromApi } from "../../registry/teams/teams.service";
import { GRANT_ACCESS_ACTION_LABEL, interpretAccessGrantError } from "../users.adapter";
import { canPersistUserAccessScope, grantUserAccess } from "../users.service";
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

// B-USUARIOS-POR-PATIO F2 — máscara do CPF no "dar acesso" (a rota também exige CPF).
function cpfInput(value: string): string {
  return formatDocumentBr(normalizeDigits(value).slice(0, 11));
}

function toScopeOptionList(
  data: { readonly items: readonly { id: string; name: string }[]; readonly source: "api" | "mock" | "fallback"; readonly fallbackReason?: string },
): UserAccessScopeOptionList {
  return {
    source: data.source,
    items: data.items.map((item) => ({ id: item.id, name: item.name })),
    fallbackReason: data.fallbackReason,
  };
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
  const scopeRequested = useRef(false);
  const yardOptions = useUserYardOptions(context);

  useEffect(() => {
    if (scopeRequested.current) return;
    scopeRequested.current = true;
    let cancelled = false;
    let settled = false;
    setAccessScopeLoadState("loading");
    void (async () => {
      try {
        const [branches, teams, profiles] = await Promise.all([
          listBranchesFromApi(context),
          listTeamsFromApi(context),
          listProfilesFromApi(context),
        ]);
        if (cancelled) return;
        setScopeOptionLists({
          BRANCH: toScopeOptionList(branches),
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
  }, [context]);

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
    if (accessScopeLoadState !== "loaded" || !canPersistUserAccessScope(accessScopeLoadState)) return;
    setNameError(null);
    setCpfError(null);
    setSaving(true);
    try {
      const creationScopes = accessScopeEntries.filter(
        (entry) => entry.scopeType === "ORGANIZATION" || entry.scopeType === "BRANCH" || entry.scopeType === "YARD",
      );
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
        />

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Dando acesso…" : "Dar acesso"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}