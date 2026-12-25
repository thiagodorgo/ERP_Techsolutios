import type { CSSProperties } from "react";
import { useState } from "react";

import { Input, Select } from "../../../components/ui";
import type {
  UserAccessScopeEntry,
  UserAccessScopeLoadState,
  UserAccessScopeOptionList,
  UserAccessScopeType,
} from "../users.types";

// B-J2-M09-07 — as três dimensões com recurso, na ordem de apresentação, que sobram para a edição fina (pátios ficam
// em lista própria, multi-marcação). ORGANIZATION não entra aqui: é um controle sem seletor de recurso (checkbox). Os
// rótulos seguem o mapeamento do contrato (BRANCH=setor/filial, AUTHORITY=delegacia/órgão, TEAM=UOP).
const RESOURCE_DIMENSIONS: ReadonlyArray<{ readonly scopeType: Exclude<UserAccessScopeType, "ORGANIZATION" | "YARD">; readonly label: string }> = [
  { scopeType: "BRANCH", label: "Setor/filial" },
  { scopeType: "AUTHORITY", label: "Delegacia/órgão" },
  { scopeType: "TEAM", label: "UOP" },
];

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const fieldsetStyle: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-6)", padding: "var(--space-10)", margin: 0 };
const legendStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, padding: "0 var(--space-6)" };
const hintStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const gridStyle: CSSProperties = { display: "grid", gap: "var(--space-6)", marginTop: "var(--space-6)" };
const yardListStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "var(--space-4)", marginTop: "var(--space-6)", maxHeight: 220, overflowY: "auto", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-6)", padding: "var(--space-6)" };
const scopeOptionStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 32, cursor: "pointer" };
const moreOptionsStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "var(--space-6)", marginTop: "var(--space-6)" };

// ORGANIZATION nunca carrega recurso (resourceId = null); as demais dimensões preservam o id recebido.
export function normalizeScopeEntry(scopeType: UserAccessScopeType, resourceId: string | null): UserAccessScopeEntry {
  return { scopeType, resourceId: scopeType === "ORGANIZATION" ? null : resourceId };
}

/**
 * B-USUARIOS-POR-PATIO F2 — campo do escopo de acesso, controlado (value/onChange), sem estado interno além da busca
 * de pátios. "Onde a pessoa trabalha": "Empresa inteira" (só para quem vê a empresa inteira) ou PÁTIOS com várias
 * marcações e busca (D-5/D-6); filial, órgão e UOP ficam em "Mais opções", preservadas para a empresa inteira. Só em
 * `loadState === "loaded"` os controles são renderizados — fora dele o campo mostra carregando/erro e o salvar fica
 * bloqueado (ver canPersistUserAccessScope).
 */
export function UserAccessScopeField({
  id,
  loadState,
  value,
  optionLists,
  onChange,
  error,
  wholeCompany = true,
}: {
  readonly id?: string;
  readonly loadState: UserAccessScopeLoadState;
  readonly value: readonly UserAccessScopeEntry[];
  readonly optionLists: Partial<Record<UserAccessScopeType, UserAccessScopeOptionList>>;
  readonly onChange: (entries: readonly UserAccessScopeEntry[]) => void;
  readonly error?: string;
  // B-USUARIOS-POR-PATIO F2 — quem não vê a empresa inteira não marca "Empresa inteira" nem filial/órgão/UOP; para o
  // gestor, as dimensões que a pessoa já tem aparecem como texto e são preservadas ao salvar.
  readonly wholeCompany?: boolean;
}) {
  const [yardSearch, setYardSearch] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);

  const hasOrganization = value.some((entry) => entry.scopeType === "ORGANIZATION");
  const yardEntries = value.filter((entry) => entry.scopeType === "YARD");
  const yardOptions = optionLists.YARD?.items ?? [];
  const normSearch = yardSearch.trim().toLowerCase();
  const visibleYards = normSearch ? yardOptions.filter((item) => item.name.toLowerCase().includes(normSearch)) : yardOptions;
  const hasYardSourceFallback = optionLists.YARD?.source === "fallback";

  const nonYardEntries = value.filter((entry) => entry.scopeType !== "YARD");

  function toggleOrganization(checked: boolean) {
    const rest = value.filter((entry) => entry.scopeType !== "ORGANIZATION");
    onChange(checked ? [...rest, normalizeScopeEntry("ORGANIZATION", null)] : rest);
  }

  function toggleYard(resourceId: string) {
    const has = yardEntries.some((entry) => entry.resourceId === resourceId);
    const rest = value.filter((entry) => !(entry.scopeType === "YARD" && entry.resourceId === resourceId));
    onChange(has ? rest : [...rest, normalizeScopeEntry("YARD", resourceId)]);
  }

  function setSingleEntry(scopeType: Exclude<UserAccessScopeType, "ORGANIZATION" | "YARD">, resourceId: string | null) {
    const rest = nonYardEntries.filter((entry) => entry.scopeType !== scopeType);
    onChange([...rest, normalizeScopeEntry(scopeType, resourceId)]);
  }

  function clearSingleEntry(scopeType: Exclude<UserAccessScopeType, "ORGANIZATION" | "YARD">) {
    onChange(nonYardEntries.filter((entry) => entry.scopeType !== scopeType));
  }

  return (
    <fieldset
      id={id}
      style={{ ...fieldsetStyle, ...fullWidth }}
      data-state={loadState}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
    >
      <legend style={legendStyle}>Onde a pessoa trabalha</legend>
      {loadState === "loading" ? (
        <small style={hintStyle}>Carregando alcance…</small>
      ) : loadState === "error" ? (
        <small className="form-error">Não foi possível carregar o alcance.</small>
      ) : (
        <div style={gridStyle}>
          {wholeCompany ? (
            <label style={scopeOptionStyle}>
              <input
                id={id ? `${id}-organization` : undefined}
                type="checkbox"
                checked={hasOrganization}
                onChange={(event) => toggleOrganization(event.target.checked)}
              />
              <span>Empresa inteira</span>
            </label>
          ) : null}

          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)" }}>
              <span style={hintStyle}>Pátios</span>
              {wholeCompany && hasOrganization ? <small style={hintStyle}>(marcar a empresa inteira cobre todos os pátios)</small> : null}
            </div>
            <Input
              id={id ? `${id}-yard-search` : undefined}
              label="Buscar pátio"
              placeholder="Digite para filtrar"
              value={yardSearch}
              onChange={(event) => setYardSearch(event.target.value)}
            />
            <div style={yardListStyle} role="group" aria-label="Pátios">
              {visibleYards.length === 0 ? (
                <small style={hintStyle}>{normSearch ? "Nenhum pátio encontrado." : "Nenhum pátio disponível."}</small>
              ) : (
                visibleYards.map((item) => (
                  <label key={item.id} style={scopeOptionStyle}>
                    <input
                      id={id ? `${id}-yard-${item.id}` : undefined}
                      type="checkbox"
                      checked={yardEntries.some((entry) => entry.resourceId === item.id)}
                      onChange={() => toggleYard(item.id)}
                    />
                    <span>{item.name}</span>
                  </label>
                ))
              )}
            </div>
            {hasYardSourceFallback ? <small className="form-error">Não foi possível carregar todos os pátios.</small> : null}
          </div>

          {wholeCompany ? (
            <div>
              <button
                type="button"
                className="pat-btn"
                onClick={() => setMoreOpen((open) => !open)}
                aria-expanded={moreOpen}
              >
                {moreOpen ? "Fechar" : "Mais opções"} (setor/filial, órgão, UOP)
              </button>
              {moreOpen ? (
                <div style={moreOptionsStyle}>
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
                            if (!next) clearSingleEntry(dimension.scopeType);
                            else setSingleEntry(dimension.scopeType, next);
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
              ) : null}
            </div>
          ) : null}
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