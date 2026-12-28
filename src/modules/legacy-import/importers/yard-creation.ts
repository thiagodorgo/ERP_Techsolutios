import { assertCreationRequirements } from "../../creation-requirements/creation-requirements.js";
import type { CreateYardInput } from "../../yard/yard.types.js";
import type { LegacyImportIssueCode, LegacyImportIssueSeverity } from "../legacy-import-issues.types.js";
import type { LegacySourceRow } from "../legacy-row.transformer.js";

type YardCompanyCriteria = Pick<Required<CreateYardInput>,
  "yardGroupId" | "financialAccountId" | "cityIbgeCode" | "zipCode" | "timezone"
>;

type LegacyYardPayload = YardCompanyCriteria & Pick<Required<CreateYardInput>,
  "branchId" | "name" | "address" | "active"
> & Pick<CreateYardInput,
  "street" | "addressNumber" | "addressComplement" | "addressNeighborhood" | "addressCity" | "addressState"
>;

type LegacyYardSource = {
  readonly sourceTable: "patios";
  readonly sourceKey: string;
};

export type LegacyYardCreationDecision = LegacyYardSource & (
  | { readonly kind: "create"; readonly payload: LegacyYardPayload }
  | {
      readonly kind: Extract<LegacyImportIssueCode, "hold_missing_criteria">;
      readonly severity: Extract<LegacyImportIssueSeverity, "review">;
      readonly field: string;
    }
);

export type LegacyYardCreationInput = {
  /** Linhas já recortadas para o lote. */
  readonly patios: readonly LegacySourceRow[];
  /** Chave pa_empresa. Só uma filial aceita pode ter ID; null representa recusa. */
  readonly validatedBranchByCompany: ReadonlyMap<string, string | null>;
  /** Chave pa_empresa. Critérios explícitos da empresa, fornecidos pelo chamador. */
  readonly criteriaByCompany: ReadonlyMap<string, Readonly<Partial<YardCompanyCriteria>>>;
};

class MissingYardCriterion {
  constructor(readonly field: string) {}
}

export function projectYardCreation(input: LegacyYardCreationInput): readonly LegacyYardCreationDecision[] {
  return input.patios.map((row): LegacyYardCreationDecision => {
    const sourceKey = String(row.pa_id ?? "").trim();
    if (!sourceKey) throw new Error("legacy_yard_source_key_missing");
    const source = { sourceTable: "patios", sourceKey } as const;
    const company = String(row.pa_empresa ?? "").trim();
    const criteria = company ? input.criteriaByCompany.get(company) : undefined;
    const branchId = company ? input.validatedBranchByCompany.get(company) : undefined;
    const address = legacyText(row.pa_endereco);
    const payload: LegacyYardPayload = {
      branchId: branchId ?? "",
      yardGroupId: criteria?.yardGroupId ?? "",
      financialAccountId: criteria?.financialAccountId ?? "",
      cityIbgeCode: criteria?.cityIbgeCode ?? "",
      zipCode: criteria?.zipCode ?? "",
      timezone: criteria?.timezone ?? "",
      name: legacyText(row.pa_descricao) ?? "",
      address: address ?? "",
      street: address,
      addressNumber: typeof row.pa_end_num === "number" ? String(row.pa_end_num) : legacyText(row.pa_end_num),
      addressComplement: legacyText(row.pa_end_comp),
      addressNeighborhood: legacyText(row.pa_bairro),
      addressCity: legacyText(row.pa_cidade),
      addressState: legacyText(row.pa_uf),
      active: legacyText(row.pa_apagado)?.toUpperCase() !== "S",
    };

    try {
      assertCreationRequirements("yard", {
        branch_id: payload.branchId,
        yard_group_id: payload.yardGroupId,
        financial_account_id: payload.financialAccountId,
        city_ibge_code: payload.cityIbgeCode,
        zip_code: payload.zipCode,
        timezone: payload.timezone,
      }, (_model, field) => new MissingYardCriterion(field));
      // Nome e endereço fazem parte do contrato de criação de Yard além dos critérios do registro.
      if (!payload.name) throw new MissingYardCriterion("name");
      if (!payload.address) throw new MissingYardCriterion("address");
    } catch (error) {
      if (!(error instanceof MissingYardCriterion)) throw error;
      return { ...source, kind: "hold_missing_criteria", severity: "review", field: error.field };
    }

    return { ...source, kind: "create", payload };
  });
}

export type LegacyYardCreationPreview = {
  readonly sourceTable: "patios";
  readonly sourceCount: number;
  readonly wouldCreateCount: number;
  readonly holdCount: number;
  readonly holds: readonly Readonly<LegacyYardSource & { field: string }>[];
};

/** Resume as decisões do lote selecionado sem expor os payloads de criação. */
export function projectYardCreationPreview(input: LegacyYardCreationInput): LegacyYardCreationPreview {
  const decisions = projectYardCreation(input);
  const holds = decisions
    .filter((decision) => decision.kind === "hold_missing_criteria")
    .map(({ sourceTable, sourceKey, field }) => ({ sourceTable, sourceKey, field }));

  return {
    sourceTable: "patios",
    sourceCount: input.patios.length,
    wouldCreateCount: decisions.length - holds.length,
    holdCount: holds.length,
    holds,
  };
}

function legacyText(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}
