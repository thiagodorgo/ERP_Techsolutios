import { useEffect, useRef, type CSSProperties } from "react";

import { Alert, Checkbox } from "../../../../components/ui";
import { branchReceitaSummary, formatReceitaDate, receitaStatusLabel } from "../branches.adapter";
import type { BranchItem, BranchReceitaFields, BranchReceitaLookup } from "../branches.types";

export const RECEITA_FIELDS = [
  ["name", "Nome empresarial"],
  ["tradeName", "Nome fantasia"],
  ["postalCode", "CEP"],
  ["street", "Logradouro"],
  ["number", "Número"],
  ["complement", "Complemento"],
  ["district", "Bairro"],
  ["city", "Cidade"],
  ["state", "UF"],
  ["cityIbge", "Código do município"],
] as const satisfies readonly (readonly [keyof BranchReceitaFields, string])[];

export type ReceitaField = keyof BranchReceitaFields;

const comparisonGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) max-content",
  gap: "var(--space-4) var(--space-12)",
  alignItems: "center",
  overflowWrap: "anywhere",
  fontSize: "var(--text-sm)",
};

export function BranchReceitaComparison({
  branch, lookup, selected, onSelect, applySituation, onSelectSituation,
}: {
  branch: BranchItem | null;
  lookup: BranchReceitaLookup;
  selected: ReadonlySet<ReceitaField>;
  onSelect: (field: ReceitaField, checked: boolean) => void;
  applySituation: boolean;
  onSelectSituation: (checked: boolean) => void;
}) {
  const title = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => { title.current?.focus(); }, []);

  return (
    <section aria-label="Comparação com a Receita">
      <h3 ref={title} tabIndex={-1}>Dados da Receita e dados do cadastro</h3>
      <p>Fonte: Receita Federal via Serpro · consulta de {formatReceitaDate(lookup.checkedAt)}</p>
      <p>Marque os campos que deseja preencher. Revise os valores antes de salvar.</p>
      {lookup.nearLimit ? (
        <Alert title="Limite mensal próximo" tone="warning">Restam poucas consultas neste mês.</Alert>
      ) : null}
      <div role="table" aria-label="Dados consultados" style={{ display: "grid", rowGap: "var(--space-6)" }}>
        <div role="row" style={comparisonGrid}>
          <strong role="columnheader">Campo</strong>
          <strong role="columnheader">Cadastro</strong>
          <strong role="columnheader">Receita</strong>
          <strong role="columnheader">Aplicar</strong>
        </div>
        {RECEITA_FIELDS.map(([field, label]) => {
          const value = lookup.fields[field];
          return (
            <div role="row" key={field} style={comparisonGrid}>
              <span role="rowheader">{label}</span>
              <span role="cell">{branch?.[field] ?? "—"}</span>
              <span role="cell">{value ?? "Não informado"}</span>
              <span role="cell">
                {value ? (
                  <Checkbox label="" aria-label={`Aplicar ${label.toLocaleLowerCase("pt-BR")}`}
                    checked={selected.has(field)} onChange={(event) => onSelect(field, event.target.checked)} />
                ) : "—"}
              </span>
            </div>
          );
        })}
        <div role="row" style={comparisonGrid}>
          <span role="rowheader">Atividade principal (CNAE)</span>
          <span role="cell">—</span>
          <span role="cell">{[lookup.primaryCnae.code, lookup.primaryCnae.description].filter(Boolean).join(" · ") || "Não informada"}</span>
          <span role="cell">—</span>
        </div>
        <div role="row" style={comparisonGrid}>
          <span role="rowheader">Situação na Receita</span>
          <span role="cell">{branchReceitaSummary(branch)}</span>
          <span role="cell">{receitaStatusLabel(lookup.situation.status)} desde {formatReceitaDate(lookup.situation.statusDate)}</span>
          <span role="cell">
            <Checkbox label="" aria-label="Aplicar situação na Receita" checked={applySituation}
              onChange={(event) => onSelectSituation(event.target.checked)} />
          </span>
        </div>
      </div>
    </section>
  );
}
