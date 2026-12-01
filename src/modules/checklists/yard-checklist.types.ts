import type { ChecklistRunRole } from "./checklist.types.js";

export const YARD_VEHICLE_INSPECTION_TYPES = ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"] as const;
export type YardVehicleInspectionType = (typeof YARD_VEHICLE_INSPECTION_TYPES)[number];

export const YARD_CHECKLIST_ROLES = ["custody_yard", "custody_exit"] as const satisfies readonly ChecklistRunRole[];
export type YardChecklistRole = (typeof YARD_CHECKLIST_ROLES)[number];

const TRAILER_WORDS = ["carreta", "semirreboque", "semi-reboque", "reboque"] as const;

/**
 * O cadastro canônico tem três categorias de preço. O formulário, porém, mantém caminhão e reboque separados
 * como no legado. A distinção é derivada do tipo cadastrado; não existe seletor manual de formulário.
 */
export function resolveYardVehicleInspectionType(input: {
  readonly category: string;
  readonly name: string;
}): YardVehicleInspectionType | undefined {
  if (input.category === "MOTORCYCLE") return "MOTORCYCLE";
  if (input.category === "CAR") return "CAR";
  if (input.category !== "TRUCK") return undefined;

  const normalized = input.name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

  return TRAILER_WORDS.some((word) => new RegExp(`(?:^|[^a-z0-9])${word}(?:$|[^a-z0-9])`).test(normalized))
    ? "TRAILER"
    : "TRUCK";
}

