import type { CSSProperties } from "react";

import { Select } from "../../../components/ui";
import type {
  UserAccessScopeEntry,
  UserAccessScopeLoadState,
  UserAccessScopeOptionList,
  UserAccessScopeType,
} from "../users.types";

// B-J2-M09-07 — as quatro dimensões com recurso, na ordem de apresentação. ORGANIZATION não entra aqui: é um controle
// sem seletor de recurso (checkbox). Os rótulos seguem o mapeamento do contrato (BRANCH=setor/filial, YARD=pátio,
// TEAM=UOP, AUTHORITY=delegacia/órgão).
const RESOURCE_DIMENSIONS: ReadonlyArray<{ readonly scopeType: Exclude<UserAccessScopeType, "ORGANIZATION">; readonly label: string }> = [
  { scopeType: "YARD", label: "Pátio" },
  { scopeType: "BRANCH", label: "Setor/filial" },
  { scopeType: "AUTHORITY", label: "Delegacia/órgão" },
  { scopeType: "TEAM", label: "UOP" },
];

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const fieldsetStyle: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-6)", padding: "var(--space-10)", margin: 0 };
const legendStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, padding: "0 var(--space-6)" };
const hintStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const scopeGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "var(--space-6)", marginTop: "var(--space-6)" };
const scopeOptionStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 44, cursor: "pointer" };

// ORGANIZATION nunca carrega recurso (resourceId = null); as demais dimensões preservam o id recebido.
export function normalizeScopeEntry(scopeType: UserAccessScopeType, resourceId: string | null): UserAccessScopeEntry {
  return { scopeType, resourceId: scopeType === "ORGANIZATION" ? null : resourceId };
}

/**
 * B-J2-M09-07 — campo do escopo de acesso, controlado (value/onChange), sem estado interno: recebe as entradas e as
 * listas de opção já resolvidas pelos serviços existentes. `source: "fallback"` numa dimensão vira aviso visível (a
 * fonte falhou), nunca silêncio vazio. Só em `loadState === "loaded"` os controles são renderizados — fora dele o
 * campo mostra carregando/erro e o salvar fica bloqueado (ver canPersistUserAccessScope).
 */
export function UserAccessScopeField({
  id,
  loadState,
  value,
  optionLists,
  onChange,
  error,
}: {
  readonly id?: string;
  readonly loadState: UserAccessScopeLoadState;
  readonly value: readonly UserAccessScopeEntry[];
  readonly optionLists: Partial<Record<UserAccessScopeType, UserAccessScopeOptionList>>;
  readonly onChange: (entries: readonly UserAccessScopeEntry[]) => void;
  readonly error?: string;
}) {
  const hasOrganization = value.some((entry) => entry.scopeType === "ORGANIZATION");

  function setEntry(scopeType: UserAccessScopeType, resourceId: string | null) {
    const rest = value.filter((entry) => entry.scopeType !== scopeType);
    onChange([...rest, normalizeScopeEntry(scopeType, resourceId)]);
  }

  function clearEntry(scopeType: UserAccessScopeType) {
    onChange(value.filter((entry) => entry.scopeType !== scopeType));
  }

  return (
    <fieldset
      id={id}
      style={{ ...fieldsetStyle, ...fullWidth }}
      data-state={loadState}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
    >
      <legend style={legendStyle}>Escopo de acesso</legend>
      {loadState === "loading" ? (
        <small style={hintStyle}>Carregando escopo de acesso…</small>
      ) : loadState === "error" ? (
        <small className="form-error">Não foi possível carregar o escopo de acesso.</small>
      ) : (
        <div style={scopeGridStyle}>
          <label style={scopeOptionStyle}>
            <input
              id={id ? `${id}-organization` : undefined}
              type="checkbox"
              checked={hasOrganization}
              onChange={(event) => (event.target.checked ? setEntry("ORGANIZATION", null) : clearEntry("ORGANIZATION"))}
            />
            <span>Organização</span>
          </label>

          {RESOURCE_DIMENSIONS.map((dimension) => {
            const list = optionLists[dimension.scopeType];
            const selected = value.find((entry) => entry.scopeType === dimension.scopeType);
            return (
              <div key={dimension.scopeType}>
                <Select
                  id={id ? `${id}-${dimension.scopeType.toLowerCase()}` : undefined}
                  label={dimension.label}
                  value={selected?.resourceId ?? ""}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (!next) clearEntry(dimension.scopeType);
                    else setEntry(dimension.scopeType, next);
                  }}
                >
                  <option value="">Não definido</option>
                  {(list?.items ?? []).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
                {list?.source === "fallback" ? <small className="form-error">Não foi possível carregar as opções de {dimension.label}.</small> : null}
              </div>
            );
          })}
        </div>
      )}
      {error ? (
        <small className="form-error" id={id ? `${id}-error` : undefined}>
          {error}
        </small>
      ) : null}
    </fieldset>
  );
}