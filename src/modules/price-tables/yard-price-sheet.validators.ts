import { PRICING_MODES, YardPriceSheetError, type PricingMode } from "./yard-price-sheet.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

export function parseVehicleCategory(value: unknown): string {
  const normalized = assertNonEmptyString(value, "vehicleCategory", 40).toUpperCase();
  if (!/^[A-Z0-9_]+$/.test(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_vehicle_category", "vehicleCategory must contain only letters, digits and underscore.");
  }
  return normalized;
}

export function parseItemName(value: unknown): string {
  return assertNonEmptyString(value, "name", 160);
}

// PATCH: campo AUSENTE (undefined) mantém; campo PRESENTE e inválido ("" ou tipo errado) responde 400 — nunca
// 200 ignorando a alteração em silêncio (achado 2 da 2ª revisão do PR #666).
export function parseOptionalItemName(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return parseItemName(value);
}

export function parsePricingMode(value: unknown): PricingMode {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(PRICING_MODES as readonly string[]).includes(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_pricing_mode", `pricingMode must be one of: ${PRICING_MODES.join(", ")}.`);
  }
  return normalized as PricingMode;
}

export function parseOptionalPricingMode(value: unknown): PricingMode | undefined {
  if (value === undefined) return undefined;
  return parsePricingMode(value);
}

// Teto da coluna `value` DECIMAL(12,2): 10 dígitos inteiros e 2 decimais. Acima disso o Postgres recusa (P2020) e a
// memória aceitava — a validação vive aqui para os dois caminhos responderem o mesmo 400.
export const SHEET_ITEM_VALUE_MAX = 9_999_999_999.99;
export const SHEET_ITEM_PERCENT_MAX = 100;

function invalidValue(message: string): YardPriceSheetError {
  return new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_value", message);
}

// B-LEG-M01-10 (achado 1, dinheiro) — o valor é número JSON ou texto numérico com ponto decimal. Recusa com 400:
// ausente/vazio/só espaço (required_field), booleano, objeto, NaN/Infinito, negativo, mais de 2 casas decimais
// (a coluna arredondaria em silêncio) e acima do teto da coluna. O percentual (PERCENT) vai de 0 a 100.
// B-SEG-ROTAS-ESCOPO-PATIO (D-1, dinheiro) — no máximo 2 casas medidas sobre o TEXTO do número, sem tolerância
// numérica: "0.290000001" recusa em vez de virar 0,29 em silêncio; zeros à direita seguem livres ("10.500").
const AT_MOST_TWO_DECIMALS = /^[+-]?(?:\d+(?:\.\d{0,2}0*)?|\.\d{1,2}0*)$/;

export function parseSheetItemValue(value: unknown, pricingMode?: PricingMode): number {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "required_field", "value is required.");
  }
  let parsed: number;
  let decimalText: string;
  if (typeof value === "number") {
    parsed = value;
    decimalText = String(value);
  } else if (typeof value === "string" && /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(value.trim())) {
    parsed = Number(value.trim());
    decimalText = value.trim();
  } else {
    throw invalidValue("value must be a number.");
  }
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw invalidValue("value must be a number greater than or equal to zero.");
  }
  if (!AT_MOST_TWO_DECIMALS.test(decimalText)) {
    throw invalidValue("value must have at most 2 decimal places.");
  }
  if (parsed > SHEET_ITEM_VALUE_MAX) {
    throw invalidValue(`value must be at most ${SHEET_ITEM_VALUE_MAX}.`);
  }
  assertPercentWithinBounds(parsed, pricingMode);
  return parsed;
}

export function assertPercentWithinBounds(value: number, pricingMode: PricingMode | undefined): void {
  if (pricingMode === "PERCENT" && value > SHEET_ITEM_PERCENT_MAX) {
    throw invalidValue(`value must be between 0 and ${SHEET_ITEM_PERCENT_MAX} when pricingMode is PERCENT.`);
  }
}

export function parseOptionalSheetItemValue(value: unknown, pricingMode?: PricingMode): number | undefined {
  if (value === undefined) return undefined;
  return parseSheetItemValue(value, pricingMode);
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (!uuidPattern.test(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}
