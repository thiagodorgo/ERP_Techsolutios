import { YardError } from "../../yard/yard.types.js";
import {
  parseAddress,
  parseName,
  parseOptionalCityIbgeCode,
  parseOptionalText,
  parseOptionalUf,
  parseOptionalZipCode,
  parseRequiredUuid,
  parseTimezone,
  readTextInput,
} from "../../yard/yard.validators.js";
import type { LegacySourceRow } from "../legacy-row.transformer.js";
import {
  projectYardCreation,
  type LegacyYardCreationDecision,
  type LegacyYardCreationInput,
} from "./yard-creation.js";

export type LegacyYardCompletionInput = Omit<LegacyYardCreationInput, "patios"> & {
  /** Linha do acervo recuperada pelo chamador a partir da origem da espera. */
  readonly row: LegacySourceRow;
  /** Respostas só desta linha, com as chaves de campo devolvidas na espera. */
  readonly answers: Readonly<Record<string, unknown>>;
};

const rowColumns = new Map([
  ["name", "pa_descricao"],
  ["address", "pa_endereco"],
]);

const companyFields = new Map<string, "yardGroupId" | "financialAccountId" | "cityIbgeCode" | "zipCode" | "timezone">([
  ["yard_group_id", "yardGroupId"],
  ["financial_account_id", "financialAccountId"],
  ["city_ibge_code", "cityIbgeCode"],
  ["zip_code", "zipCode"],
  ["timezone", "timezone"],
]);

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

export function projectYardCompletion(input: LegacyYardCompletionInput): LegacyYardCreationDecision {
  const row = { ...input.row };
  const company = String(row.pa_empresa ?? "").trim();
  const criteria = { ...input.criteriaByCompany.get(company) };

  for (const [field, answer] of Object.entries(input.answers)) {
    const column = rowColumns.get(field);
    const criterion = companyFields.get(field);
    if (column !== undefined && isMissing(row[column])) {
      const value = readTextInput(answer, field);
      row[column] = field === "address" ? parseAddress(value) : parseName(value);
    } else if (criterion !== undefined && isMissing(criteria[criterion])) {
      const value = readTextInput(answer, field);
      if (value === undefined) throw new YardError(400, "YARD_INVALID", "required_field", `${field} is required.`);
      criteria[criterion] = value;
    } else {
      throw Object.assign(new Error(`Campo indisponível para completar: ${field}.`), {
        statusCode: 422,
        code: "legacy_yard_completion_field_not_allowed",
        field,
      });
    }
  }

  // O projetor reaplica o registro de requisitos. As respostas existem apenas nesta projeção.
  const [decision] = projectYardCreation({
    patios: [row],
    validatedBranchByCompany: input.validatedBranchByCompany,
    criteriaByCompany: new Map([[company, criteria]]),
  });
  if (decision.kind !== "create") return decision;

  const { payload } = decision;
  parseRequiredUuid(payload.branchId, "branchId");
  parseRequiredUuid(payload.yardGroupId, "yardGroupId");
  parseRequiredUuid(payload.financialAccountId, "financialAccountId");
  parseOptionalUf(payload.addressState);
  parseOptionalText(payload.addressNumber, "addressNumber", 20);
  parseOptionalText(payload.addressComplement, "addressComplement", 240);
  parseOptionalText(payload.addressNeighborhood, "addressNeighborhood", 240);
  parseOptionalText(payload.addressCity, "addressCity", 240);

  return {
    ...decision,
    payload: {
      ...payload,
      name: parseName(payload.name),
      address: parseAddress(payload.address),
      timezone: parseTimezone(payload.timezone),
      // Esses campos já passaram pela exigência de presença do projetor.
      cityIbgeCode: parseOptionalCityIbgeCode(payload.cityIbgeCode) ?? payload.cityIbgeCode,
      zipCode: parseOptionalZipCode(payload.zipCode) ?? payload.zipCode,
    },
  };
}
