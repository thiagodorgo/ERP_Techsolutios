import { nullableString, nullableYear, parseChassis, parseRenavam } from "../../impound/impound.validators.js";
import type { VehicleFichaCurrent, VehicleResultJson, VehicleResultRestriction, VehicleResultVehicle } from "./external-vehicle-lookup.types.js";
import type { VehicleRegistryVehicleResult } from "./external-lookup.types.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-13a1 §3.3 — FUNÇÕES PURAS da regra de dado (sem I/O, sem Prisma, sem HTTP).
//
// Duas propriedades vivem aqui:
//   (1) só campo VAZIO da ficha recebe valor; o que o operador escreveu fica igual, byte a byte;
//   (2) o que sai do provedor passa pela MESMA normalização da correção manual (`parseChassis`,
//       `parseRenavam`, `nullableString(…, 80|80|40)`, `nullableYear` de impound.validators) e pela
//       allowlist de chaves: chave desconhecida ou dado de pessoa não chega ao banco nem à resposta.
// A identidade agregadora não aparece aqui de propósito (§3.3, A1.6).
// -----------------------------------------------------------------------------------------------

/** Campos da ficha que a consulta pode preencher. A placa nunca muda (§3.3). */
export const VEHICLE_FILL_FIELDS = [
  "vehicleChassis",
  "vehicleRenavam",
  "vehicleBrand",
  "vehicleModel",
  "vehicleColor",
  "vehicleYear",
] as const;

export type VehicleFillField = (typeof VEHICLE_FILL_FIELDS)[number];

/**
 * D-Ω5P-REC-10: a identificação do veículo é atribuição da VISTORIA. Com `vehicle_unidentified = true`,
 * chassi e renavam NÃO são preenchidos pela consulta; marca, modelo, cor e ano são (§3.3, A1.4, M3).
 */
export const IDENTIFIER_FIELDS: ReadonlySet<string> = new Set<string>(["vehicleChassis", "vehicleRenavam"]);

/** Valor já normalizado pela mesma regra da correção manual, chaveado como o provedor entrega. */
type NormalizedProviderVehicle = {
  readonly chassis: string | undefined;
  readonly renavam: string | undefined;
  readonly brand: string | null | undefined;
  readonly model: string | null | undefined;
  readonly color: string | null | undefined;
  readonly year: number | null | undefined;
};

/** Chave do provedor correspondente a cada campo da ficha (a allowlist de §3.7). */
const PROVIDER_KEY: Readonly<Record<VehicleFillField, keyof NormalizedProviderVehicle>> = {
  vehicleChassis: "chassis",
  vehicleRenavam: "renavam",
  vehicleBrand: "brand",
  vehicleModel: "model",
  vehicleColor: "color",
  vehicleYear: "year",
};

/** §3.7 — no máximo 50 restrições guardadas por consulta. */
export const VEHICLE_RESTRICTION_LIMIT = 50;

/**
 * O patch da ficha: só os campos que a consulta vai escrever. Os demais ficam AUSENTES e o `compact`
 * de `PrismaImpoundRepository.updateProcess` não os toca — é o que garante "campo preenchido fica igual,
 * byte a byte" (A1.4). A forma é a de `UpdateImpoundProcessInput` (impound.types) nos seis campos.
 */
export type VehicleFillPatch = {
  readonly vehicleChassis?: string;
  readonly vehicleRenavam?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly vehicleYear?: number;
};

export type VehicleFillPlan = {
  readonly patch: VehicleFillPatch;
  /** Nomes ORDENADOS para o payload do evento ADJUSTMENT — nomes, nunca valores (§3.3, A1.5). */
  readonly fields: readonly VehicleFillField[];
};

/** Campo vazio = `NULL` ou texto em branco (§3.3). Ano nunca é "em branco": só `null`. */
export function isBlankFichaValue(value: string | number | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  return typeof value === "string" && value.trim() === "";
}

/**
 * §3.3 — "valor do provedor que o validador recusa é tratado como AUSENTE (não preenche, não derruba a
 * consulta)". Os validadores da correção manual LANÇAM (`optionalString` acima do limite, `nullableYear`
 * fora de 1900–2100); o valor é saneado ANTES de entrar neles, campo a campo, para um campo recusado não
 * arrastar os outros e para a consulta nunca falhar por dado ruim do provedor.
 */
function sanitizeProviderVehicle(providerVehicle: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    chassis: sanitizeText(providerVehicle.chassis, 40),
    renavam: sanitizeText(providerVehicle.renavam, 40),
    brand: sanitizeText(providerVehicle.brand, 80),
    model: sanitizeText(providerVehicle.model, 80),
    color: sanitizeText(providerVehicle.color, 40),
    year: sanitizeYear(providerVehicle.year),
  };
}

/** Devolve `undefined` (ausente) para o que o validador recusaria; `null` preserva o "limpa" do PATCH. */
function sanitizeText(value: unknown, maxLength: number): unknown {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return undefined;
  return trimmed;
}

function sanitizeYear(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 2100) return undefined;
  return parsed;
}

/**
 * §3.3 — o plano de preenchimento: só campo vazio, com a normalização da correção manual e sem
 * identificadores em veículo não identificado. Puro: o repositório aplica o plano sob a trava.
 */
export function planVehicleFill(current: VehicleFichaCurrent, providerVehicle: Readonly<Record<string, unknown>>): VehicleFillPlan {
  const vehicle = sanitizeProviderVehicle(providerVehicle);
  const normalized: NormalizedProviderVehicle = {
    chassis: parseChassis(vehicle.chassis),
    renavam: parseRenavam(vehicle.renavam),
    brand: nullableString(vehicle.brand, 80),
    model: nullableString(vehicle.model, 80),
    color: nullableString(vehicle.color, 40),
    year: nullableYear(vehicle.year),
  };
  const patch: { -readonly [key in VehicleFillField]?: string | number } = {};
  const fields: VehicleFillField[] = [];
  for (const field of VEHICLE_FILL_FIELDS) {
    if (!isBlankFichaValue(current[field])) continue;
    if (current.vehicleUnidentified && IDENTIFIER_FIELDS.has(field)) continue;
    const value = normalized[PROVIDER_KEY[field]];
    if (value === null || value === undefined) continue;
    patch[field] = value;
    fields.push(field);
  }
  // Mesma ordem da correção manual (`changedPatchFields` de impound.service.ts): nomes ordenados.
  fields.sort();
  // O estreitamento é sonoro por construção: `vehicleYear` só recebe o retorno de `nullableYear`
  // (número) e os outros cinco só recebem `parseChassis`/`parseRenavam`/`nullableString` (texto).
  return { patch: patch as VehicleFillPatch, fields };
}

/** §3.7 — allowlist do veículo: exatamente as seis chaves, cada uma valor ou `null`. */
export function pickVehicleFields(raw: Readonly<Record<string, unknown>>): VehicleResultVehicle {
  return {
    brand: pickText(raw.brand),
    model: pickText(raw.model),
    color: pickText(raw.color),
    year: pickYear(raw.year),
    chassis: pickText(raw.chassis),
    renavam: pickText(raw.renavam),
  };
}

/** §3.7 — `restrictions = [{ code }]`, no máximo 50; restrição sem código não é restrição. */
export function pickRestrictions(raw: readonly Readonly<Record<string, unknown>>[] | undefined): readonly VehicleResultRestriction[] {
  const picked: VehicleResultRestriction[] = [];
  for (const item of raw ?? []) {
    const code = typeof item?.code === "string" ? item.code.trim() : "";
    if (code === "") continue;
    picked.push({ code });
    if (picked.length >= VEHICLE_RESTRICTION_LIMIT) break;
  }
  return picked;
}

/**
 * §3.4 passo 4 — o conteúdo privado de `vehicle_result`. Só as chaves da allowlist: nada de resposta
 * bruta, custo, moeda, dado de pessoa nem `tenant_id` (A1.16, M19).
 */
export function buildVehicleResultJson(
  result: Extract<VehicleRegistryVehicleResult, { status: "FOUND" }>,
  filledFields: readonly string[],
): VehicleResultJson {
  return {
    vehicle: pickVehicleFields(result.vehicle),
    restrictions: pickRestrictions(result.restrictions),
    observedAt: typeof result.observedAt === "string" && result.observedAt.trim() !== "" ? result.observedAt.trim() : null,
    filledFields: [...filledFields],
  };
}

const EMPTY_VEHICLE: VehicleResultVehicle = { brand: null, model: null, color: null, year: null, chassis: null, renavam: null };

/**
 * Leitura de volta do JSONB guardado (§3.6). Tolerante por construção: o que não estiver na forma
 * allowlist vira "desconhecido" (`null`/lista vazia), nunca um valor inventado — o painel não inventa
 * série, e ausência de restrição jamais é apresentada como "sem restrição" (§3.8).
 */
export function readVehicleResultJson(value: unknown): VehicleResultJson | null {
  if (value === null || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const restrictions = Array.isArray(raw.restrictions)
    ? raw.restrictions
        .map((item) => (item !== null && typeof item === "object" && typeof (item as Record<string, unknown>).code === "string" ? { code: ((item as Record<string, unknown>).code as string).trim() } : null))
        .filter((item): item is VehicleResultRestriction => item !== null && item.code !== "")
        .slice(0, VEHICLE_RESTRICTION_LIMIT)
    : [];
  const filledFields = Array.isArray(raw.filledFields) ? raw.filledFields.filter((field): field is string => typeof field === "string") : [];
  return {
    vehicle: raw.vehicle === null || typeof raw.vehicle !== "object" ? EMPTY_VEHICLE : pickVehicleFields(raw.vehicle as Readonly<Record<string, unknown>>),
    restrictions,
    observedAt: typeof raw.observedAt === "string" && raw.observedAt.trim() !== "" ? raw.observedAt : null,
    filledFields,
  };
}

function pickText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function pickYear(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : Number.NaN;
  return Number.isInteger(parsed) ? parsed : null;
}
