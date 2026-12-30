import type { InspectionAssessmentFields, InspectionData } from "./processes.types";

export const EVALUATION_PERMISSION = "screen:patios:processo:ficha-avaliacao";

/** Lista fechada decidida pelo dono, nesta ordem. */
export const FUEL_OPTIONS = ["Gasolina", "Álcool (etanol)", "Diesel", "GNV", "Outro"] as const;

export const PLATE_OPTIONS = [
  { value: "S", label: "Sim" },
  { value: "N", label: "Não" },
  { value: "A", label: "Avariado" },
] as const;

export type EvaluationField = "door_count" | "manufacture_year" | "plate_condition" | "fuel_type" | "fuel_quantity" | "has_key";
export type EvaluationValues = Record<EvaluationField, string>;

export function evaluationValues(data: InspectionAssessmentFields): EvaluationValues {
  return {
    door_count: data.doorCount == null ? "" : String(data.doorCount),
    manufacture_year: data.manufactureYear == null ? "" : String(data.manufactureYear),
    plate_condition: data.plateCondition ?? "",
    fuel_type: data.fuelType ?? "",
    fuel_quantity: data.fuelQuantity == null ? "" : data.fuelQuantity.replace(".", ","),
    has_key: data.hasKey == null ? "" : String(data.hasKey),
  };
}

/** Só o que a pessoa mexeu. Campo intocado não viaja: valor antigo fora da lista fica byte a byte como está. */
export function evaluationChanges(before: EvaluationValues, after: EvaluationValues): Record<string, string> {
  const changes: Record<string, string> = {};
  for (const key of Object.keys(before) as EvaluationField[]) {
    if (after[key] !== before[key]) changes[key] = after[key].trim();
  }
  return changes;
}

function listed(value: string | null | undefined, options: readonly { readonly value: string; readonly label: string }[]): string {
  if (!value) return "Não informado";
  return options.find((option) => option.value === value)?.label ?? `Valor anterior: ${value}`;
}

const fuelAsOptions = FUEL_OPTIONS.map((label) => ({ value: label, label }));

export function evaluationRows(data: InspectionData): readonly (readonly [string, string])[] {
  return [
    ["Quantidade de portas", data.doorCount == null ? "Não informado" : String(data.doorCount)],
    ["Ano de fabricação", data.manufactureYear == null ? "Não informado" : String(data.manufactureYear)],
    ["Placa", listed(data.plateCondition, PLATE_OPTIONS)],
    ["Combustível", listed(data.fuelType, fuelAsOptions)],
    ["Quantidade de combustível", data.fuelQuantity == null ? "Não informado" : `${data.fuelQuantity.replace(".", ",")} litros`],
    ["Tem chave", data.hasKey == null ? "Não informado" : data.hasKey ? "Sim" : "Não"],
  ];
}

export function evaluationError(values: EvaluationValues, changes: Record<string, string>, currentYear = new Date().getUTCFullYear()): string | null {
  const doors = values.door_count.trim();
  if ("door_count" in changes && doors !== "" && !/^\d{1,2}$/.test(doors)) return "Portas: informe um número inteiro de 0 a 99.";
  const year = values.manufacture_year.trim();
  if ("manufacture_year" in changes && year !== "" && !(/^\d{4}$/.test(year) && Number(year) >= 1900 && Number(year) <= currentYear + 1)) {
    return `Ano de fabricação: informe um ano de 1900 a ${currentYear + 1}.`;
  }
  const litres = values.fuel_quantity.trim();
  if ("fuel_quantity" in changes && litres !== "" && !(/^\d+([.,]\d+)?$/.test(litres) && Number(litres.replace(",", ".")) <= 9_999_999.9)) {
    return "Quantidade de combustível: informe os litros, por exemplo 12,5.";
  }
  return null;
}
