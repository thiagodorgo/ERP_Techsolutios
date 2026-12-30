import { ChecklistError, type ChecklistRun, type ChecklistRunAnswer, type ChecklistTemplateComponent } from "./checklist.types.js";

export const COLLECTION_ODOMETER = "collection-odometer";
export const COLLECTION_FUEL = "collection-fuel-level";
export type CollectionFuelLevel = "empty" | "quarter" | "half" | "three_quarters" | "full";
type Instrument = typeof COLLECTION_ODOMETER | typeof COLLECTION_FUEL;

export function isCollectionInspection(run: { readonly role?: string | null; readonly executionTemplateType?: string | null }): boolean {
  return run.role == null ? run.executionTemplateType === "towing_collection" : run.role === "collection";
}

export function collectionInstrument(component: Pick<ChecklistTemplateComponent, "componentKey" | "label" | "type">): Instrument | undefined {
  const key = component.componentKey.split(".").at(-1) ?? component.componentKey;
  const label = component.label.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (component.type === "observation" &&
      (["vi_km", "odometer", "odometer_km"].includes(key) ||
        /^(h?odometro|quilometragem|km(?: no h?odometro| do veiculo)?)(?:\s*\(km\))?$/.test(label))) return COLLECTION_ODOMETER;
  if (component.type === "single_choice" &&
      (["vi_qntcombustivel", "fuel_level"].includes(key) ||
        /^(nivel d[eo] )?combustivel$/.test(label))) return COLLECTION_FUEL;
  return undefined;
}

function validOdometer(value: unknown): number | null {
  const km = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof km === "number" && Number.isInteger(km) && km >= 0 && km <= 2_147_483_647 ? km : null;
}

function validFuelLevel(value: unknown): CollectionFuelLevel | null {
  if (typeof value !== "string") return null;
  switch (value.trim().toLowerCase()) {
    case "vazio": case "empty": return "empty";
    case "1/4": case "quarter": return "quarter";
    case "1/2": case "half": return "half";
    case "3/4": case "three_quarters": return "three_quarters";
    case "cheio": case "full": return "full";
    default: return null;
  }
}

export function isSupplementalInstrument(id: string): id is Instrument {
  return id === COLLECTION_ODOMETER || id === COLLECTION_FUEL;
}

export function parseSupplementalInstrument(id: Instrument, value: unknown, actionId?: string) {
  if (id === COLLECTION_ODOMETER) {
    const km = validOdometer(value);
    if (value !== null && km === null) throw invalidInstrument();
    return { collectionOdometerKm: km, collectionOdometerActionId: actionId };
  }
  const level = validFuelLevel(value);
  if (value !== null && level === null) throw invalidInstrument();
  return { collectionFuelLevel: level, collectionFuelActionId: actionId };
}

function invalidInstrument() {
  return new ChecklistError(422, "CHECKLIST_INSTRUMENT_INVALID", "checklist_instrument_invalid", "Informe uma leitura válida para o veículo.");
}

export function readCollectionInstruments(
  run: ChecklistRun,
  components: readonly ChecklistTemplateComponent[],
  answers: readonly ChecklistRunAnswer[],
) {
  if (!isCollectionInspection(run)) return undefined;
  const odometer = components.find((component) => collectionInstrument(component) === COLLECTION_ODOMETER);
  const fuel = components.find((component) => collectionInstrument(component) === COLLECTION_FUEL);
  const valueOf = (component?: ChecklistTemplateComponent) => answers.find((answer) => answer.componentId === component?.id)?.value;
  return {
    odometerKm: odometer ? validOdometer(valueOf(odometer)) : run.collectionOdometerKm ?? null,
    fuelLevel: fuel ? validFuelLevel(valueOf(fuel)) : run.collectionFuelLevel ?? null,
  };
}
