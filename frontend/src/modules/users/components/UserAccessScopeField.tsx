import type { CSSProperties } from "react";
import { useState } from "react";

import { Button } from "../../../components/ui";
import type {
  AssignableScopeIds,
  UserAccessScopeEntry,
  UserAccessScopeLoadState,
  UserAccessScopeOptionList,
  UserAccessScopeType,
} from "../users.types";

const resourceDimensions = [
  { type: "BRANCH", label: "Setores e filiais" },
  { type: "AUTHORITY", label: "Delegacias e órgãos" },
  { type: "TEAM", label: "Equipes operacionais" },
] as const;

const fieldsetStyle: CSSProperties = {
  gridColumn: "1 / -1",
  minWidth: 0,
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-6)",
  padding: "var(--space-10)",
  margin: 0,
};
const infoStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))",
  gap: "var(--space-12)",
  marginTop: "var(--space-8)",
};
const optionsStyle: CSSProperties = {
  display: "grid",
  alignContent: "start",
  maxHeight: 168,
  overflowY: "auto",
};
const optionStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--space-8)",
  minHeight: 32,
  overflowWrap: "anywhere",
};

export function normalizeScopeEntry(scopeType: UserAccessScopeType, resourceId: string | null): UserAccessScopeEntry {
  return { scopeType, resourceId: scopeType === "ORGANIZATION" ? null : resourceId };
}

export function UserAccessScopeField({
  id,
  loadState,
  value,
  optionLists,
  onChange,
  error,
  wholeCompany = true,
  assignableScopeIds,
  initialAccess = false,
  yardsLoading = false,
  onRetry,
  disabled = false,
  showLegend = true,
}: {
  readonly id?: string;
  readonly loadState: UserAccessScopeLoadState;
  readonly value: readonly UserAccessScopeEntry[];
  readonly optionLists: Partial<Record<UserAccessScopeType, UserAccessScopeOptionList>>;
  readonly onChange: (entries: readonly UserAccessScopeEntry[]) => void;
  readonly error?: string;
  readonly wholeCompany?: boolean;
  readonly assignableScopeIds?: AssignableScopeIds;
  readonly initialAccess?: boolean;
  readonly yardsLoading?: boolean;
  readonly onRetry?: () => void;
  readonly disabled?: boolean;
  readonly showLegend?: boolean;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const hasOrganization = value.some((entry) => entry.scopeType === "ORGANIZATION");

  function toggle(scopeType: UserAccessScopeType, resourceId: string | null) {
    const matches = (entry: UserAccessScopeEntry) => entry.scopeType === scopeType && entry.resourceId === resourceId;
    onChange(value.some(matches) ? value.filter((entry) => !matches(entry)) : [...value, normalizeScopeEntry(scopeType, resourceId)]);
  }

  function renderOptions(type: Exclude<UserAccessScopeType, "ORGANIZATION">, label: string) {
    const list = optionLists[type];
    const selected = value.filter((entry) => entry.scopeType === type);
    const options = list?.items ?? [];
    const hiddenCount = selected.filter((entry) => !options.some((option) => option.id === entry.resourceId)).length;
    const sectionIsEditable = wholeCompany || type === "YARD" || (!initialAccess && type !== "YARD_GROUP");
    const permittedIds = type === "YARD_GROUP" ? undefined : assignableScopeIds?.[type];
    const mayChange = (id: string) => sectionIsEditable && (
      wholeCompany || (permittedIds ? permittedIds.includes(id) : type === "YARD")
    );
    const choosable = options.filter((option) => mayChange(option.id) || selected.some((entry) => entry.resourceId === option.id));
    if (!wholeCompany && type !== "YARD" && choosable.length === 0 && selected.length === 0) return null;
    return (
      <div key={type} role="group" aria-label={label}>
        <div style={infoStyle}>{label}</div>
        {type === "YARD" && yardsLoading ? (
          <small role="status" style={infoStyle}>Carregando pátios…</small>
        ) : list?.source === "fallback" ? (
          <small role="alert" className="form-error">{type === "YARD" ? "Não foi possível carregar todos os pátios." : `Não foi possível carregar as opções de ${label.toLowerCase()}.`}</small>
        ) : (
          <div style={optionsStyle}>
            {choosable.map((option) => mayChange(option.id) ? (
              <label key={option.id} style={optionStyle}>
                <input
                  id={id ? `${id}-${type.toLowerCase()}-${option.id}` : undefined}
                  type="checkbox"
                  checked={selected.some((entry) => entry.resourceId === option.id)}
                  onChange={() => toggle(type, option.id)}
                />
                <span>{option.name}</span>
              </label>
            ) : <span key={option.id} style={optionStyle}>{option.name}</span>)}
            {sectionIsEditable && choosable.length === 0 ? <small style={infoStyle}>{type === "YARD" ? "Nenhum pátio disponível." : "Nenhuma opção disponível."}</small> : null}
          </div>
        )}
        {hiddenCount > 0 ? <small style={infoStyle}>{hiddenCount === 1 ? "1 vínculo mantido" : `${hiddenCount} vínculos mantidos`} sem nome disponível.</small> : null}
      </div>
    );
  }

  return (
    <fieldset
      id={id}
      tabIndex={-1}
      disabled={disabled}
      style={fieldsetStyle}
      data-state={loadState}
      aria-invalid={error ? true : undefined}
      aria-describedby={error && id ? `${id}-error` : undefined}
    >
      <legend className={showLegend ? undefined : "sr-only"}>Onde a pessoa trabalha</legend>
      {loadState === "loading" ? (
        <small role="status" style={infoStyle}>Carregando alcance…</small>
      ) : loadState === "error" ? (
        <>
          <small role="alert" className="form-error">Não foi possível carregar o alcance.</small>
          {onRetry ? <Button type="button" variant="ghost" onClick={onRetry}>Tentar de novo</Button> : null}
        </>
      ) : (
        <>
          {wholeCompany ? (
            <label style={optionStyle}>
              <input
                id={id ? `${id}-organization` : undefined}
                type="checkbox"
                checked={hasOrganization}
                onChange={() => toggle("ORGANIZATION", null)}
              />
              <span>Empresa inteira</span>
            </label>
          ) : hasOrganization ? <p style={infoStyle}>Empresa inteira</p> : null}
          <div style={gridStyle}>{renderOptions("YARD", "Pátios")}{moreOpen || (!wholeCompany && !initialAccess)
            ? (initialAccess ? resourceDimensions.slice(0, 1) : resourceDimensions).map(({ type, label }) => renderOptions(type, label))
            : null}</div>
          {wholeCompany ? (
            <Button type="button" variant="ghost" onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen}>
              {initialAccess ? "Filiais e setores" : moreOpen ? "Fechar opções" : "Mais opções (setor/filial, órgão, UOP)"}
            </Button>
          ) : null}
        </>
      )}
      {loadState === "loaded" && onRetry && Object.values(optionLists).some((list) => list?.source === "fallback") ? (
        <Button type="button" variant="ghost" onClick={onRetry}>Recarregar opções</Button>
      ) : null}
      {error ? <small role="alert" className="form-error" id={id ? `${id}-error` : undefined}>{error}</small> : null}
    </fieldset>
  );
}
